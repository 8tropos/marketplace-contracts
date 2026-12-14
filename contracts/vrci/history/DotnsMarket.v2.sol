// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

// Derived from SequenceMarket.sol of 0xsequence/marketplace-contracts (Apache-2.0, commit 26ed8e0).
// Adapted by VRCI for dotNS names (.dot) on Polkadot Hub. See VRCI-CHANGES.md for every change.

import {IERC20} from "@0xsequence/erc-1155/contracts/interfaces/IERC20.sol";
import {IERC165} from "@0xsequence/erc-1155/contracts/interfaces/IERC165.sol";
import {TransferHelper} from "@uniswap/lib/contracts/libraries/TransferHelper.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";

/// The dotNS registrar (ERC-721). Transfers are payable in dotNS 1.1.0 (cross-tier transfer fee).
interface IDotnsRegistrar {
  function ownerOf(uint256 tokenId) external view returns (address);
  function getApproved(uint256 tokenId) external view returns (address);
  function isApprovedForAll(address owner, address operator) external view returns (bool);
  function safeTransferFrom(address from, address to, uint256 tokenId) external payable;
  /// dotNS 1.1.0. Removed in later releases: a failing call is read as "no fee".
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
 * - The buyer pays the price to the seller and the service fee on top (price * feeBps / 10000) to
 *   the fee recipient, in an allowed ERC-20 currency (USDC).
 * - The buyer also pays, in the native token (PAS/DOT):
 *   - the name's escrow deposit, to the seller: that deposit moves with the name to the buyer
 *     (dotNS rebinds the escrow position on every transfer);
 *   - the dotNS transfer fee, when dotNS charges one for this transfer (dotNS 1.1.0, cross-tier).
 * - Everything happens in one transaction, or not at all.
 *
 * For an offer the market holds the native part until the offer is accepted (then it goes to the
 * seller and to dotNS, any surplus back to the bidder) or cancelled (then all of it goes back to the
 * bidder). The token part is pulled from the bidder on acceptance, using the bidder's ERC-20 approval.
 *
 * No upgrade function. The fee rate of a request is fixed when the request is created and can never
 * exceed MAX_FEE_BPS. The owner can change only the fee (for new requests), the fee recipient and
 * the allowed currencies; the owner can never move names or funds of users.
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
  }

  struct Request {
    address creator;
    bool isListing;
    uint64 expiry;
    uint256 tokenId;
    address currency;
    uint16 feeBps; // fee rate fixed at creation
    uint128 price; // what the seller receives
    uint128 held; // offers only: native value held for the deposit refund and the dotNS transfer fee
  }

  //
  // Constants and configuration
  //

  /// Hard ceiling for the service fee: 25 %. Nobody can set a higher fee, not even the owner.
  uint256 public constant MAX_FEE_BPS = 2500;
  uint256 private constant BPS = 10000;

  /// The dotNS registrar (ERC-721). The only token this market trades.
  IDotnsRegistrar public immutable registrar;
  /// The dotNS name escrow that holds the registration deposits.
  IDotnsNameEscrow public immutable nameEscrow;
  /// The dotNS registry, used to clear the seller's records when a name is sold (dotNS 2.0 and later).
  IDotnsRegistry public immutable registry;

  address public feeRecipient;
  uint256 public feeBps;
  mapping(address => bool) public currencyAllowed;

  mapping(uint256 => Request) internal _requests;
  mapping(address => uint256) public invalidBeforeId;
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
    uint256 feeBps,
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
  event FeeChanged(address recipient, uint256 feeBps);
  event CurrencyAllowed(address indexed currency, bool allowed);

  error InvalidPrice();
  error InvalidExpiry();
  error InvalidCurrency();
  error InvalidFee();
  error InvalidRequestId(uint256 requestId);
  error Invalidated();
  error InvalidTokenApproval(uint256 tokenId, address owner);
  error InvalidCurrencyApproval(address currency, uint256 amount, address owner);
  error InvalidDeposit(uint256 expected, uint256 sent);
  error UnsupportedDeposit(uint256 tokenId);
  error Soulbound(uint256 tokenId);
  error SelfTrade();
  error RenounceDisabled();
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
    uint256 feeBps_
  ) {
    _requireInterface(registrar_, 0x80ac58cd); // ERC-721
    if (nameEscrow_.code.length == 0) {
      revert UnsupportedContractInterface(nameEscrow_, 0);
    }
    if (registry_.code.length == 0) {
      revert UnsupportedContractInterface(registry_, 0);
    }
    if (owner_ == address(0)) {
      revert InvalidFee();
    }
    registrar = IDotnsRegistrar(registrar_);
    nameEscrow = IDotnsNameEscrow(nameEscrow_);
    registry = IDotnsRegistry(registry_);
    _setFee(feeRecipient_, feeBps_);
    _setCurrencyAllowed(currency_, true);
    _transferOwnership(owner_);
  }

  /// Set the service fee and its recipient for new requests. Existing requests keep their rate.
  function setFee(address recipient, uint256 bps) external onlyOwner {
    _setFee(recipient, bps);
  }

  function setCurrencyAllowed(address currency, bool allowed) external onlyOwner {
    _setCurrencyAllowed(currency, allowed);
  }

  /// Disabled: without an owner the fee recipient could never be changed again.
  function renounceOwnership() public view override onlyOwner {
    revert RenounceDisabled();
  }

  function _setFee(address recipient, uint256 bps) internal {
    // The recipient must always be set: open requests keep their fee rate, so a zero recipient
    // would block every open request that carries a fee.
    if (bps > MAX_FEE_BPS || recipient == address(0) || recipient == address(this)) {
      revert InvalidFee();
    }
    feeRecipient = recipient;
    feeBps = bps;
    emit FeeChanged(recipient, bps);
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
   * Listing: approve the market for the name first; send no native value.
   * Offer: approve the market for `price + fee` of the currency, and send `nativeDueFor(tokenId, you)`
   * as native value (deposit refund + dotNS transfer fee). That value comes back on cancel.
   */
  function createRequest(RequestParams calldata params) external payable nonReentrant returns (uint256 requestId) {
    if (params.price == 0) {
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

    uint256 rate = feeBps;
    uint256 held;
    if (params.isListing) {
      if (msg.value != 0) {
        revert InvalidDeposit(0, msg.value);
      }
      if (!_hasApprovedToken(params.tokenId, msg.sender)) {
        revert InvalidTokenApproval(params.tokenId, msg.sender);
      }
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
      uint256 total = uint256(params.price) + feeOf(params.price, rate);
      if (!_hasApprovedCurrency(params.currency, total, msg.sender)) {
        revert InvalidCurrencyApproval(params.currency, total, msg.sender);
      }
    }

    requestId = _nextRequestId;
    _nextRequestId++;
    _requests[requestId] = Request({
      creator: msg.sender,
      isListing: params.isListing,
      expiry: params.expiry,
      tokenId: params.tokenId,
      currency: params.currency,
      feeBps: uint16(rate),
      price: params.price,
      held: uint128(held)
    });

    emit RequestCreated(
      requestId, msg.sender, params.tokenId, params.isListing, params.currency, params.price, params.expiry, rate, held
    );
  }

  /**
   * Accept a request.
   * Listing: the caller buys. Approve `price + fee` of the currency and send `nativeDueFor(tokenId, you)`.
   * Offer: the caller sells. Approve the market for the name; send no native value.
   */
  function acceptRequest(uint256 requestId) external payable nonReentrant {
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
    if (request.creator == msg.sender) {
      revert SelfTrade();
    }

    address buyer;
    address seller;
    if (request.isListing) {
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
    delete _requests[requestId];

    // Token part: the seller receives the full price, the buyer pays the fee on top.
    uint256 fee = feeOf(request.price, request.feeBps);
    TransferHelper.safeTransferFrom(request.currency, buyer, seller, request.price);
    if (fee > 0) {
      TransferHelper.safeTransferFrom(request.currency, buyer, feeRecipient, fee);
    }
    // Native part: the deposit refund goes to the seller.
    if (deposit > 0) {
      TransferHelper.safeTransferETH(seller, deposit);
    }
    // Hand the name over clean: drop the seller's records and subnames (dotNS 2.0 and later).
    bool cleared = _tryClear(request.tokenId);
    // Name to the buyer; dotNS takes its transfer fee (if any) from the value sent along.
    registrar.safeTransferFrom{value: transferFee}(seller, buyer, request.tokenId);
    if (refund > 0) {
      TransferHelper.safeTransferETH(buyer, refund);
    }

    emit RequestAccepted(
      requestId, msg.sender, request.tokenId, buyer, seller, request.price, fee, deposit, transferFee, cleared
    );
  }

  /// Cancel your own request. An offer's held native value goes back to you.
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

  /// A request is valid when someone other than its creator can accept it right now.
  function isRequestValid(uint256 requestId) public view returns (bool valid, Request memory request) {
    request = _requests[requestId];
    if (
      request.creator == address(0) || requestId < invalidBeforeId[request.creator] || _isExpired(request)
        || _isSoulbound(request.tokenId)
    ) {
      return (false, request);
    }
    if (request.isListing) {
      valid = _hasApprovedToken(request.tokenId, request.creator);
    } else {
      address owner_ = _ownerOf(request.tokenId);
      valid = owner_ != address(0) && owner_ != request.creator
        && _hasApprovedCurrency(
          request.currency, uint256(request.price) + feeOf(request.price, request.feeBps), request.creator
        ) && _heldCovers(request.tokenId, request.creator, request.held);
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

  /// Service fee for a price at a rate (rounded down). The buyer pays it on top of the price.
  function feeOf(uint256 price, uint256 bps) public pure returns (uint256) {
    return price * bps / BPS;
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
  function transferFeeOf(uint256 tokenId, address to) public view returns (uint256) {
    try registrar.quoteTransferFee(tokenId, to) returns (uint256 fee) {
      return fee;
    } catch {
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

  function _heldCovers(uint256 tokenId, address buyer, uint256 held) internal view returns (bool) {
    try this.nativeDueFor(tokenId, buyer) returns (uint256 due) {
      return held >= due;
    } catch {
      return false;
    }
  }

  function _isSoulbound(uint256 tokenId) internal view returns (bool soulbound) {
    try registrar.isSoulbound(tokenId) returns (bool s) {
      soulbound = s;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  function _tryClear(uint256 tokenId) internal returns (bool cleared) {
    try registry.clear(bytes32(tokenId)) {
      cleared = true;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  function _ownerOf(uint256 tokenId) internal view returns (address owner_) {
    try registrar.ownerOf(tokenId) returns (address o) {
      owner_ = o;
    } catch {} // solhint-disable-line no-empty-blocks
  }

  function _hasApprovedCurrency(address currency, uint256 amount, address who) internal view returns (bool) {
    return IERC20(currency).balanceOf(who) >= amount && IERC20(currency).allowance(who, address(this)) >= amount;
  }

  /// The name is owned by `who` and the market may move it (per-name approval or operator approval).
  function _hasApprovedToken(uint256 tokenId, address who) internal view returns (bool) {
    address owner_ = _ownerOf(tokenId);
    if (owner_ == address(0) || owner_ != who) {
      return false;
    }
    address operator;
    try registrar.getApproved(tokenId) returns (address o) {
      operator = o;
    } catch {} // solhint-disable-line no-empty-blocks
    return operator == address(this) || registrar.isApprovedForAll(who, address(this));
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
