// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

// Derived from SequenceMarket.sol of 0xsequence/marketplace-contracts (Apache-2.0, commit 26ed8e0).
// Adapted by VRCI for dotNS names (.dot) on Polkadot Hub. See VRCI-CHANGES.md for every change.

import {IERC20} from "@0xsequence/erc-1155/contracts/interfaces/IERC20.sol";
import {IERC165} from "@0xsequence/erc-1155/contracts/interfaces/IERC165.sol";
import {TransferHelper} from "@uniswap/lib/contracts/libraries/TransferHelper.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// The dotNS registrar (ERC-721). Transfers are payable in dotNS 1.1.0 (cross-tier transfer fee).
interface IDotnsRegistrar {
  function ownerOf(uint256 tokenId) external view returns (address);
  function getApproved(uint256 tokenId) external view returns (address);
  function isApprovedForAll(address owner, address operator) external view returns (bool);
  function safeTransferFrom(address from, address to, uint256 tokenId) external payable;
  /// dotNS 1.1.0. May be removed in a later release: only a call that fails WITHOUT error data (the
  /// function does not exist) is read as "no fee". Any other failure stops the sale (v5).
  function quoteTransferFee(uint256 tokenId, address to) external view returns (uint256);
  function isSoulbound(uint256 tokenId) external view returns (bool);
}

/// The dotNS registry. `clear` exists from dotNS 2.0; on older releases the call fails and is skipped.
interface IDotnsRegistry {
  function clear(bytes32 node) external;
}

/// Read-only view on the dotNS name escrow, which holds the refundable registration deposit of a name.
interface IDotnsNameEscrow {
  struct ReleasePosition {
    address recipient;
    address asset;
    uint256 amount;
    uint64 withdrawAvailableAt;
    bool released;
    bool claimed;
    uint64 redeemableUntil;
  }

  function getReleasePosition(uint256 tokenId) external view returns (ReleasePosition memory position);
}

/**
 * Market for dotNS names: listings (seller asks a price) and offers (buyer bids on a name).
 *
 * One rule for both directions: the BUYER pays every cost, the seller receives exactly the price.
 * - The buyer pays the price to the seller and the service fee on top to the fee recipient, in an
 *   allowed ERC-20 currency (a USD stablecoin with 6 decimals, such as USDC).
 * - The service fee follows a falling, marginal schedule (like income tax brackets): each band of
 *   the price is charged at its own rate, and every next band has the same or a lower rate. So the
 *   fee never jumps when the price goes up, and the effective rate drops for expensive names.
 *   The fee of a request is computed and stored when the request is created; a later schedule
 *   change never changes an open request. No band can exceed MAX_FEE_BPS.
 * - The buyer also pays, in the native token (PAS/DOT):
 *   - the name's escrow deposit, to the seller: that deposit moves with the name to the buyer
 *     (dotNS rebinds the escrow position on every transfer; checked after the transfer);
 *   - the dotNS transfer fee, when dotNS charges one for this transfer (dotNS 1.1.0, cross-tier).
 * - Everything happens in one transaction, or not at all.
 * - v4: the creator signs the highest service fee they accept (`maxFee`). If the owner raises the
 *   schedule before the request lands, the request fails instead of costing more. Together with the
 *   fixed price this caps everything a buyer can ever pay in the currency for that request.
 * - v4: a request in a currency that the owner no longer allows can not be accepted any more
 *   (it can still be cancelled, and the held native value still goes back).
 * - v5: a name that became soulbound after the request was made can not be sold (checked again on
 *   acceptance, same error as on creation).
 * - v5: when dotNS can not quote its transfer fee because of an error (not because the function is
 *   missing), the sale stops instead of reading the fee as 0.
 * - v6: each request stores the fee recipient of the moment it was created. A later change of the
 *   fee recipient only applies to new requests, so open requests always pay where they said they would.
 *
 * For an offer the market holds the native part until the offer is accepted (then it goes to the
 * seller and to dotNS, any surplus back to the bidder) or cancelled (then all of it goes back to the
 * bidder). The token part is pulled from the bidder on acceptance, using the bidder's ERC-20 approval.
 *
 * A name has at most one live listing: a new listing replaces the older ones, and a listing needs a
 * per-name approval (which dotNS clears on every transfer). Old listings can therefore not come back.
 *
 * No upgrade function. The owner can change the fee schedule, the minimum price and the fee recipient
 * (all three for new requests only) and the allowed currencies, and can pause new requests and acceptances.
 * Cancelling always works. The owner can never move names or funds of users.
 */
contract DotnsMarket is Ownable2Step, ReentrancyGuard {
  //
  // Types
  //

  struct RequestParams {
    bool isListing; // true: the creator sells the name; false: the creator bids on the name
    uint256 tokenId; // dotNS token id (namehash of the label under .dot)
    uint64 expiry; // unix time (seconds) after which the request can no longer be accepted
    address currency; // ERC-20 currency, must be allowed by the owner
    uint128 price; // amount the seller receives, in currency units; the buyer pays the fee on top
    uint96 maxFee; // highest service fee the creator accepts (v4); the call fails when the schedule gives more
  }

  struct Request {
    address creator;
    bool isListing;
    uint64 expiry;
    uint256 tokenId;
    address currency;
    uint96 fee; // service fee fixed at creation, paid by the buyer on top of the price
    uint128 price; // what the seller receives
    uint128 held; // offers only: native value held for the deposit refund and the dotNS transfer fee
  }

  /// One band of the fee schedule: the part of the price up to `upTo` (above the previous band) pays `bps`.
  struct FeeTier {
    uint128 upTo;
    uint16 bps;
  }

  //
  // Constants and configuration
  //

  /// Hard ceiling for every band of the service fee: 25 %. Nobody can set a higher rate, not even the owner.
  uint256 public constant MAX_FEE_BPS = 2500;
  /// At most this many bands in the fee schedule.
  uint256 public constant MAX_FEE_TIERS = 8;
  uint256 private constant BPS = 10000;

  /// The dotNS registrar (ERC-721). The only token this market trades.
  IDotnsRegistrar public immutable registrar;
  /// The dotNS name escrow that holds the registration deposits.
  IDotnsNameEscrow public immutable nameEscrow;
  /// The dotNS registry, used to clear the seller's records when a name is sold (dotNS 2.0 and later).
  IDotnsRegistry public immutable registry;

  address public feeRecipient;
  FeeTier[] internal _feeTiers;
  /// Lowest price of a new request, in currency units.
  uint128 public minPrice;
  /// When true, no request can be created or accepted. Cancelling still works.
  bool public paused;
  mapping(address => bool) public currencyAllowed;

  mapping(uint256 => Request) internal _requests;
  mapping(address => uint256) public invalidBeforeId;
  /// The newest listing of a name. Only that listing can be bought.
  mapping(uint256 => uint256) public latestListing;
  /// v6: where the fee of an open request goes, fixed when the request is created (only set when the fee is above 0).
  mapping(uint256 => address) internal _requestFeeRecipient;
  uint256 private _nextRequestId;

  //
  // Events and errors
  //

  event RequestCreated(
    uint256 indexed requestId,
    address indexed creator,
    uint256 indexed tokenId,
    bool isListing,
    address currency,
    uint256 price,
    uint256 expiry,
    uint256 fee,
    uint256 held
  );
  event RequestAccepted(
    uint256 indexed requestId,
    address indexed acceptor,
    uint256 indexed tokenId,
    address buyer,
    address seller,
    uint256 price,
    uint256 fee,
    uint256 deposit,
    uint256 transferFee,
    bool recordsCleared
  );
  event RequestCancelled(uint256 indexed requestId, uint256 indexed tokenId);
  event RequestsInvalidated(address indexed creator, uint256 indexed invalidatedBefore);
  event FeeRecipientChanged(address recipient);
  event FeeScheduleChanged(FeeTier[] tiers);
  event MinPriceChanged(uint256 minPrice);
  event PausedChanged(bool paused);
  event CurrencyAllowed(address indexed currency, bool allowed);

  error InvalidPrice();
  error InvalidExpiry();
  error InvalidCurrency();
  error InvalidFee();
  error FeeTooHigh(uint256 fee, uint256 maxFee);
  error InvalidOwner();
  error InvalidRequestId(uint256 requestId);
  error Invalidated();
  error Superseded(uint256 requestId);
  error MarketPaused();
  error InvalidTokenApproval(uint256 tokenId, address owner);
  error InvalidCurrencyApproval(address currency, uint256 amount, address owner);
  error InvalidDeposit(uint256 expected, uint256 sent);
  error UnsupportedDeposit(uint256 tokenId);
  error DepositNotMoved(uint256 tokenId);
  error TransferNotDone(uint256 tokenId);
  error InsufficientGas();
  error Soulbound(uint256 tokenId);
  error SelfTrade();
  error RenounceDisabled();
  error TransferFeeUnknown(uint256 tokenId);
  error UnsupportedContractInterface(address contractAddress, bytes4 interfaceId);

  //
  // Setup
  //

  constructor(
    address owner_,
    address registrar_,
    address nameEscrow_,
    address registry_,
    address currency_,
    address feeRecipient_,
    FeeTier[] memory feeTiers_,
    uint128 minPrice_
  ) {
    _requireInterface(registrar_, 0x80ac58cd); // ERC-721
    if (nameEscrow_.code.length == 0) {
      revert UnsupportedContractInterface(nameEscrow_, 0);
    }
    if (registry_.code.length == 0) {
      revert UnsupportedContractInterface(registry_, 0);
    }
    if (owner_ == address(0)) {
      revert InvalidOwner();
    }
    registrar = IDotnsRegistrar(registrar_);
    nameEscrow = IDotnsNameEscrow(nameEscrow_);
    registry = IDotnsRegistry(registry_);
    _setFeeRecipient(feeRecipient_);
    _setFeeSchedule(feeTiers_);
    _setMinPrice(minPrice_);
    _setCurrencyAllowed(currency_, true);
    _transferOwnership(owner_);
  }

  /// Set where the service fee of new requests goes. Open requests keep the recipient they were created with (v6).
  function setFeeRecipient(address recipient) external onlyOwner {
    _setFeeRecipient(recipient);
  }

  /// Set the fee schedule for new requests. Open requests keep the fee they were created with.
  function setFeeSchedule(FeeTier[] calldata tiers) external onlyOwner {
    _setFeeSchedule(tiers);
  }

  function setMinPrice(uint128 minPrice_) external onlyOwner {
    _setMinPrice(minPrice_);
  }

  /// Allow or stop a currency. Stopping it also stops acceptance of open requests in it (v4); cancelling keeps working.
  function setCurrencyAllowed(address currency, bool allowed) external onlyOwner {
    _setCurrencyAllowed(currency, allowed);
  }

  /// Stop or restart new requests and acceptances, for example when dotNS changes its rules.
  function setPaused(bool paused_) external onlyOwner {
    paused = paused_;
    emit PausedChanged(paused_);
  }

  /// Disabled: without an owner the fee recipient could never be changed again.
  function renounceOwnership() public view override onlyOwner {
    revert RenounceDisabled();
  }

  function _setFeeRecipient(address recipient) internal {
    // The recipient must always be set: a zero recipient would block every request that carries a fee.
    if (recipient == address(0) || recipient == address(this)) {
      revert InvalidFee();
    }
    feeRecipient = recipient;
    emit FeeRecipientChanged(recipient);
  }

  /// Bands: 1 to MAX_FEE_TIERS, `upTo` strictly rising, the last one open-ended (type(uint128).max),
  /// every rate at most MAX_FEE_BPS and never higher than the rate of the band before.
  function _setFeeSchedule(FeeTier[] memory tiers) internal {
    uint256 len = tiers.length;
    if (len == 0 || len > MAX_FEE_TIERS || tiers[len - 1].upTo != type(uint128).max) {
      revert InvalidFee();
    }
    delete _feeTiers;
    for (uint256 i; i < len;) {
      FeeTier memory t = tiers[i];
      if (t.bps > MAX_FEE_BPS || t.upTo == 0) {
        revert InvalidFee();
      }
      if (i > 0 && (t.upTo <= tiers[i - 1].upTo || t.bps > tiers[i - 1].bps)) {
        revert InvalidFee();
      }
      _feeTiers.push(t);
      unchecked {
        ++i;
      }
    }
    emit FeeScheduleChanged(tiers);
  }

  function _setMinPrice(uint128 minPrice_) internal {
    if (minPrice_ == 0) {
      revert InvalidPrice();
    }
    minPrice = minPrice_;
    emit MinPriceChanged(minPrice_);
  }

  function _setCurrencyAllowed(address currency, bool allowed) internal {
    if (currency == address(0)) {
      revert InvalidCurrency();
    }
    currencyAllowed[currency] = allowed;
    emit CurrencyAllowed(currency, allowed);
  }

  //
  // Requests
  //

  /**
   * Create a listing (sell your name) or an offer (bid on a name).
   * Listing: approve the market for this name first (per-name approval); send no native value.
   * A new listing replaces your older listings of the same name.
   * Set `maxFee` to the fee you accept (normally `feeFor(price)` as you read it just before signing).
   * Offer: approve the market for `price + feeFor(price)` of the currency, and send
   * `nativeDueFor(tokenId, you)` as native value (deposit refund + dotNS transfer fee). That value comes back on cancel.
   */
  function createRequest(RequestParams calldata params) external payable nonReentrant returns (uint256 requestId) {
    if (paused) {
      revert MarketPaused();
    }
    if (params.price < minPrice) {
      revert InvalidPrice();
    }
    // solhint-disable-next-line not-rely-on-time
    if (params.expiry <= block.timestamp) {
      revert InvalidExpiry();
    }
    if (!currencyAllowed[params.currency]) {
      revert InvalidCurrency();
    }
    if (_isSoulbound(params.tokenId)) {
      revert Soulbound(params.tokenId);
    }

    uint256 fee = feeFor(params.price);
    if (fee > params.maxFee) {
      revert FeeTooHigh(fee, params.maxFee);
    }
    uint256 held;
    requestId = _nextRequestId;
    if (params.isListing) {
      if (msg.value != 0) {
        revert InvalidDeposit(0, msg.value);
      }
      if (!_hasListingApproval(params.tokenId, msg.sender)) {
        revert InvalidTokenApproval(params.tokenId, msg.sender);
      }
      latestListing[params.tokenId] = requestId;
    } else {
      address owner_ = _ownerOf(params.tokenId);
      if (owner_ == address(0)) {
        revert InvalidTokenApproval(params.tokenId, address(0));
      }
      if (owner_ == msg.sender) {
        revert SelfTrade();
      }
      held = nativeDueFor(params.tokenId, msg.sender);
      if (msg.value != held) {
        revert InvalidDeposit(held, msg.value);
      }
      uint256 total = uint256(params.price) + fee;
      if (!_hasApprovedCurrency(params.currency, total, msg.sender)) {
        revert InvalidCurrencyApproval(params.currency, total, msg.sender);
      }
    }

    _nextRequestId = requestId + 1;
    _requests[requestId] = Request({
      creator: msg.sender,
      isListing: params.isListing,
      expiry: params.expiry,
      tokenId: params.tokenId,
      currency: params.currency,
      fee: SafeCast.toUint96(fee),
      price: params.price,
      held: SafeCast.toUint128(held)
    });
    if (fee > 0) {
      _requestFeeRecipient[requestId] = feeRecipient;
    }

    emit RequestCreated(
      requestId, msg.sender, params.tokenId, params.isListing, params.currency, params.price, params.expiry, fee, held
    );
  }

  /**
   * Accept a request.
   * Listing: the caller buys. Approve `price + fee` of the currency and send `nativeDueFor(tokenId, you)`.
   * Offer: the caller sells. Approve the market for the name; send no native value.
   */
  function acceptRequest(uint256 requestId) external payable nonReentrant {
    if (paused) {
      revert MarketPaused();
    }
    Request memory request = _requests[requestId];
    if (request.creator == address(0)) {
      // Request cancelled, completed or never existed
      revert InvalidRequestId(requestId);
    }
    if (requestId < invalidBeforeId[request.creator]) {
      revert Invalidated();
    }
    if (_isExpired(request)) {
      revert InvalidExpiry();
    }
    if (!currencyAllowed[request.currency]) {
      revert InvalidCurrency();
    }
    // v5: the name may have become soulbound after the request was made. Same error as on creation.
    if (_isSoulbound(request.tokenId)) {
      revert Soulbound(request.tokenId);
    }
    if (request.creator == msg.sender) {
      revert SelfTrade();
    }

    address buyer;
    address seller;
    if (request.isListing) {
      if (latestListing[request.tokenId] != requestId) {
        revert Superseded(requestId);
      }
      buyer = msg.sender;
      seller = request.creator;
    } else {
      buyer = request.creator;
      seller = msg.sender;
    }
    uint256 deposit = depositOf(request.tokenId);
    uint256 transferFee = transferFeeOf(request.tokenId, buyer);
    uint256 refund;
    if (request.isListing) {
      if (msg.value != deposit + transferFee) {
        revert InvalidDeposit(deposit + transferFee, msg.value);
      }
    } else {
      if (msg.value != 0) {
        revert InvalidDeposit(0, msg.value);
      }
      if (request.held < deposit + transferFee) {
        revert InvalidDeposit(deposit + transferFee, request.held);
      }
      refund = request.held - deposit - transferFee;
    }

    // Effects before interactions
    address feeTo = _requestFeeRecipient[requestId];
    delete _requests[requestId];
    delete _requestFeeRecipient[requestId];

    // Token part: the seller receives the full price, the buyer pays the fee on top.
    TransferHelper.safeTransferFrom(request.currency, buyer, seller, request.price);
    if (request.fee > 0) {
      TransferHelper.safeTransferFrom(request.currency, buyer, feeTo, request.fee);
    }
    // Native part: the deposit refund goes to the seller.
    if (deposit > 0) {
      TransferHelper.safeTransferETH(seller, deposit);
    }
    // Hand the name over clean: drop the seller's records and subnames (dotNS 2.0 and later).
    bool cleared = _tryClear(request.tokenId);
    // Name to the buyer; dotNS takes its transfer fee (if any) from the value sent along.
    registrar.safeTransferFrom{value: transferFee}(seller, buyer, request.tokenId);
    // Check what the buyer paid for: the name, and the deposit that moved with it.
    if (_ownerOf(request.tokenId) != buyer) {
      revert TransferNotDone(request.tokenId);
    }
    if (deposit > 0) {
      IDotnsNameEscrow.ReleasePosition memory p = nameEscrow.getReleasePosition(request.tokenId);
      if (p.recipient != buyer || p.amount < deposit || p.released || p.claimed) {
        revert DepositNotMoved(request.tokenId);
      }
    }
    if (refund > 0) {
      TransferHelper.safeTransferETH(buyer, refund);
    }

    emit RequestAccepted(
      requestId, msg.sender, request.tokenId, buyer, seller, request.price, request.fee, deposit, transferFee, cleared
    );
  }

  /// Cancel your own request. An offer's held native value goes back to you. Works also while paused.
  function cancelRequest(uint256 requestId) external nonReentrant {
    _cancelRequest(requestId);
  }

  function cancelRequestBatch(uint256[] calldata requestIds) external nonReentrant {
    uint256 len = requestIds.length;
    for (uint256 i; i < len;) {
      _cancelRequest(requestIds[i]);
      unchecked {
        ++i;
      }
    }
  }

  function _cancelRequest(uint256 requestId) internal {
    Request memory request = _requests[requestId];
    if (request.creator != msg.sender) {
      revert InvalidRequestId(requestId);
    }
    delete _requests[requestId];
    delete _requestFeeRecipient[requestId];
    if (request.held > 0) {
      TransferHelper.safeTransferETH(request.creator, request.held);
    }
    emit RequestCancelled(requestId, request.tokenId);
  }

  /// Make all your current requests unacceptable. Offers stay cancellable, so held value can be taken back.
  function invalidateRequests() external {
    invalidBeforeId[msg.sender] = _nextRequestId;
    emit RequestsInvalidated(msg.sender, _nextRequestId);
  }

  //
  // Views
  //

  /// v6: where the service fee of this open request goes when it is accepted (zero when it has no fee or is gone).
  function feeRecipientOf(uint256 requestId) external view returns (address) {
    return _requestFeeRecipient[requestId];
  }

  function nextRequestId() external view returns (uint256) {
    return _nextRequestId;
  }

  function getRequest(uint256 requestId) external view returns (Request memory request) {
    return _requests[requestId];
  }

  function getRequestBatch(uint256[] calldata requestIds) external view returns (Request[] memory requests) {
    uint256 len = requestIds.length;
    requests = new Request[](len);
    for (uint256 i; i < len;) {
      requests[i] = _requests[requestIds[i]];
      unchecked {
        ++i;
      }
    }
  }

  function getFeeSchedule() external view returns (FeeTier[] memory) {
    return _feeTiers;
  }

  /// A request is valid when someone other than its creator can accept it right now.
  function isRequestValid(uint256 requestId) public view returns (bool valid, Request memory request) {
    request = _requests[requestId];
    if (
      paused || request.creator == address(0) || requestId < invalidBeforeId[request.creator] || _isExpired(request)
        || !currencyAllowed[request.currency] || _isSoulbound(request.tokenId)
    ) {
      return (false, request);
    }
    if (request.isListing) {
      // v5: the dotNS transfer fee depends on the buyer, who is not known yet; it is checked on acceptance.
      valid = _depositReadable(request.tokenId) && latestListing[request.tokenId] == requestId && _hasListingApproval(request.tokenId, request.creator);
    } else {
      address owner_ = _ownerOf(request.tokenId);
      (bool ok, uint256 due) = _nativeDue(request.tokenId, request.creator);
      valid = ok && request.held >= due && owner_ != address(0) && owner_ != request.creator
        && _hasApprovedCurrency(request.currency, uint256(request.price) + request.fee, request.creator);
    }
  }

  function isRequestValidBatch(uint256[] calldata requestIds)
    external
    view
    returns (bool[] memory valid, Request[] memory requests)
  {
    uint256 len = requestIds.length;
    valid = new bool[](len);
    requests = new Request[](len);
    for (uint256 i; i < len;) {
      (valid[i], requests[i]) = isRequestValid(requestIds[i]);
      unchecked {
        ++i;
      }
    }
  }

  /// Service fee for a new request at `price`, under the current schedule (rounded down). Paid by the buyer on top.
  function feeFor(uint256 price) public view returns (uint256) {
    uint256 sum;
    uint256 lower;
    uint256 len = _feeTiers.length;
    for (uint256 i; i < len && price > lower;) {
      FeeTier memory t = _feeTiers[i];
      uint256 upper = price < t.upTo ? price : t.upTo;
      sum += (upper - lower) * t.bps;
      lower = t.upTo;
      unchecked {
        ++i;
      }
    }
    return sum / BPS;
  }

  /**
   * The native escrow deposit that moves with the name to a buyer, and that the buyer therefore
   * refunds to the seller. 0 when the name holds no deposit for its owner (grant-backed names,
   * released or claimed positions). Reverts for a deposit in another asset than the native token.
   */
  function depositOf(uint256 tokenId) public view returns (uint256) {
    address owner_ = _ownerOf(tokenId);
    if (owner_ == address(0)) {
      return 0;
    }
    IDotnsNameEscrow.ReleasePosition memory p = nameEscrow.getReleasePosition(tokenId);
    if (p.amount == 0 || p.released || p.claimed || p.recipient != owner_) {
      return 0;
    }
    if (p.asset != address(0)) {
      revert UnsupportedDeposit(tokenId);
    }
    return p.amount;
  }

  /// The dotNS transfer fee for moving the name from its current owner to `to` (0 when dotNS charges none).
  /// v5: 0 only when the call fails without error data (the quote function does not exist). Any other
  /// failure reverts, so a broken quote never reads as "free". A failure without data can also mean
  /// that the call ran out of gas; that is safe, because dotNS checks its own fee on the transfer:
  /// a 0 that is too low makes the sale fail, it can never make the name cheaper.
  function transferFeeOf(uint256 tokenId, address to) public view returns (uint256) {
    try registrar.quoteTransferFee(tokenId, to) returns (uint256 fee) {
      return fee;
    } catch (bytes memory reason) {
      if (reason.length != 0) {
        revert TransferFeeUnknown(tokenId);
      }
      return 0;
    }
  }

  /// Native value a buyer `to` pays for the name right now: deposit refund + dotNS transfer fee.
  function nativeDueFor(uint256 tokenId, address to) public view returns (uint256) {
    return depositOf(tokenId) + transferFeeOf(tokenId, to);
  }

  //
  // Internals
  //

  function _isExpired(Request memory request) internal view returns (bool) {
    // solhint-disable-next-line not-rely-on-time
    return request.expiry <= block.timestamp;
  }

  function _nativeDue(uint256 tokenId, address buyer) internal view returns (bool ok, uint256 due) {
    try this.nativeDueFor(tokenId, buyer) returns (uint256 d) {
      return (true, d);
    } catch {
      return (false, 0);
    }
  }

  function _depositReadable(uint256 tokenId) internal view returns (bool ok) {
    try this.depositOf(tokenId) returns (uint256) {
      ok = true;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  function _isSoulbound(uint256 tokenId) internal view returns (bool soulbound) {
    try registrar.isSoulbound(tokenId) returns (bool s) {
      soulbound = s;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  /// Try to clear the records. A failure is accepted only when it was not caused by running out of gas:
  /// otherwise a seller could pick a gas limit that makes the clear fail while the sale goes through.
  function _tryClear(uint256 tokenId) internal returns (bool cleared) {
    uint256 before = gasleft();
    try registry.clear(bytes32(tokenId)) {
      cleared = true;
    } catch {
      if (gasleft() < before / 32) {
        revert InsufficientGas();
      }
    }
  }

  function _ownerOf(uint256 tokenId) internal view returns (address owner_) {
    try registrar.ownerOf(tokenId) returns (address o) {
      owner_ = o;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  function _hasApprovedCurrency(address currency, uint256 amount, address who) internal view returns (bool) {
    return IERC20(currency).balanceOf(who) >= amount && IERC20(currency).allowance(who, address(this)) >= amount;
  }

  /// A listing needs the per-name approval: dotNS clears it on every transfer, so a listing dies with
  /// the ownership it was made under. (An operator approval would survive and revive old listings.)
  function _hasListingApproval(uint256 tokenId, address who) internal view returns (bool) {
    address owner_ = _ownerOf(tokenId);
    if (owner_ == address(0) || owner_ != who) {
      return false;
    }
    try registrar.getApproved(tokenId) returns (address o) {
      return o == address(this);
    } catch {
      return false;
    }
  }

  function _requireInterface(address contractAddress, bytes4 interfaceId) internal view {
    if (contractAddress.code.length != 0) {
      try IERC165(contractAddress).supportsInterface(interfaceId) returns (bool supported) {
        if (supported) {
          return;
        }
      } catch {} // solhint-disable-line no-empty-blocks
    }
    revert UnsupportedContractInterface(contractAddress, interfaceId);
  }
}
