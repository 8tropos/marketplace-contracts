// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

// Derived from SequenceMarket.sol of 0xsequence/marketplace-contracts (Apache-2.0, commit 26ed8e0).
// Adapted by VRCI for dotNS names (.dot) on Polkadot Hub. See VRCI-CHANGES.md for every change.

import {IERC721} from "../interfaces/IERC721.sol";
import {IERC20} from "@0xsequence/erc-1155/contracts/interfaces/IERC20.sol";
import {IERC165} from "@0xsequence/erc-1155/contracts/interfaces/IERC165.sol";
import {TransferHelper} from "@uniswap/lib/contracts/libraries/TransferHelper.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";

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
 * Market for dotNS names: listings (seller asks a price) and offers (buyer bids on any name).
 *
 * One rule for both directions:
 * - The buyer pays exactly the price, in an allowed ERC-20 currency (USDC).
 * - The service fee is taken from the price; the seller receives price - fee.
 * - The buyer also refunds the name's escrow deposit (native PAS/DOT) to the seller, because that
 *   deposit moves with the name to the buyer (dotNS rebinds the escrow position on transfer).
 * - Everything happens in one transaction, or not at all.
 *
 * No upgrade function. The fee rate of a request is fixed when the request is created and can never
 * exceed MAX_FEE_BPS.
 */
contract DotnsMarket is Ownable, ReentrancyGuard {
  //
  // Types
  //

  struct RequestParams {
    bool isListing; // true: the creator sells the name; false: the creator bids on the name
    uint256 tokenId; // dotNS token id (namehash of the label under .dot)
    uint96 expiry; // unix time (seconds) after which the request can no longer be accepted
    address currency; // ERC-20 currency, must be allowed by the owner
    uint256 price; // amount the buyer pays, in currency units
  }

  struct Request {
    address creator;
    bool isListing;
    uint96 expiry;
    uint256 tokenId;
    address currency;
    uint256 price;
    uint256 feeBps; // fee rate fixed at creation
    uint256 deposit; // offers only: native deposit refund held for the seller
  }

  //
  // Constants and configuration
  //

  /// Hard ceiling for the service fee: 25 %. Nobody can set a higher fee, not even the owner.
  uint256 public constant MAX_FEE_BPS = 2500;
  uint256 private constant BPS = 10000;

  /// The dotNS registrar (ERC-721). The only token this market trades.
  address public immutable registrar;
  /// The dotNS name escrow that holds the registration deposits.
  IDotnsNameEscrow public immutable nameEscrow;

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
    uint256 deposit
  );
  event RequestAccepted(
    uint256 indexed requestId,
    address indexed acceptor,
    uint256 indexed tokenId,
    address buyer,
    address seller,
    uint256 price,
    uint256 fee,
    uint256 deposit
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
  error SelfTrade();
  error UnsupportedContractInterface(address contractAddress, bytes4 interfaceId);

  //
  // Setup
  //

  constructor(
    address owner_,
    address registrar_,
    address nameEscrow_,
    address currency_,
    address feeRecipient_,
    uint256 feeBps_
  ) {
    _requireInterface(registrar_, type(IERC721).interfaceId);
    registrar = registrar_;
    nameEscrow = IDotnsNameEscrow(nameEscrow_);
    _setFee(feeRecipient_, feeBps_);
    _setCurrencyAllowed(currency_, true);
    _transferOwnership(owner_);
  }

  /// Set the service fee for new requests. Existing requests keep the rate they were created with.
  function setFee(address recipient, uint256 bps) external onlyOwner {
    _setFee(recipient, bps);
  }

  function setCurrencyAllowed(address currency, bool allowed) external onlyOwner {
    _setCurrencyAllowed(currency, allowed);
  }

  function _setFee(address recipient, uint256 bps) internal {
    if (bps > MAX_FEE_BPS || (bps > 0 && recipient == address(0))) {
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
   * A listing needs the market approved for the name and sends no native value.
   * An offer needs the market approved for `price` of the currency, and sends the name's current
   * escrow deposit as native value (see depositOf). That deposit is returned on cancel.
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

    address owner_ = _ownerOf(params.tokenId);
    uint256 deposit;
    if (params.isListing) {
      if (msg.value != 0) {
        revert InvalidDeposit(0, msg.value);
      }
      if (!_hasApprovedToken(params.tokenId, msg.sender)) {
        revert InvalidTokenApproval(params.tokenId, msg.sender);
      }
    } else {
      if (owner_ == address(0)) {
        revert InvalidTokenApproval(params.tokenId, address(0));
      }
      if (owner_ == msg.sender) {
        revert SelfTrade();
      }
      deposit = depositOf(params.tokenId);
      if (msg.value != deposit) {
        revert InvalidDeposit(deposit, msg.value);
      }
      if (!_hasApprovedCurrency(params.currency, params.price, msg.sender)) {
        revert InvalidCurrencyApproval(params.currency, params.price, msg.sender);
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
      price: params.price,
      feeBps: feeBps,
      deposit: deposit
    });

    emit RequestCreated(
      requestId, msg.sender, params.tokenId, params.isListing, params.currency, params.price, params.expiry, feeBps, deposit
    );
  }

  /**
   * Accept a request.
   * Listing: the caller buys. Send the name's escrow deposit (depositOf) as native value and approve `price`.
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
    uint256 deposit = depositOf(request.tokenId);
    if (request.isListing) {
      buyer = msg.sender;
      seller = request.creator;
      if (msg.value != deposit) {
        revert InvalidDeposit(deposit, msg.value);
      }
    } else {
      buyer = request.creator;
      seller = msg.sender;
      if (msg.value != 0) {
        revert InvalidDeposit(0, msg.value);
      }
      // The deposit held with the offer must still match the name's deposit.
      if (request.deposit != deposit) {
        revert InvalidDeposit(deposit, request.deposit);
      }
    }

    // Effects before interactions
    delete _requests[requestId];

    uint256 fee = request.price * request.feeBps / BPS;
    if (fee > 0) {
      TransferHelper.safeTransferFrom(request.currency, buyer, feeRecipient, fee);
    }
    TransferHelper.safeTransferFrom(request.currency, buyer, seller, request.price - fee);
    if (deposit > 0) {
      TransferHelper.safeTransferETH(seller, deposit);
    }
    IERC721(registrar).safeTransferFrom(seller, buyer, request.tokenId);

    emit RequestAccepted(requestId, msg.sender, request.tokenId, buyer, seller, request.price, fee, deposit);
  }

  /// Cancel your own request. An offer's held deposit goes back to you.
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
    if (request.deposit > 0) {
      TransferHelper.safeTransferETH(request.creator, request.deposit);
    }
    emit RequestCancelled(requestId, request.tokenId);
  }

  /// Make all your current requests unacceptable. Offers stay cancellable, so held deposits can be taken back.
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

  /// A request is valid when it can be accepted right now (by someone other than its creator).
  function isRequestValid(uint256 requestId) public view returns (bool valid, Request memory request) {
    request = _requests[requestId];
    if (request.creator == address(0) || requestId < invalidBeforeId[request.creator] || _isExpired(request)) {
      return (false, request);
    }
    if (request.isListing) {
      valid = _hasApprovedToken(request.tokenId, request.creator);
    } else {
      address owner_ = _ownerOf(request.tokenId);
      valid = owner_ != address(0) && owner_ != request.creator
        && _hasApprovedCurrency(request.currency, request.price, request.creator)
        && _depositMatches(request.tokenId, request.deposit);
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

  /**
   * The native escrow deposit that moves with the name to a buyer, and that the buyer therefore refunds to the seller.
   * 0 when the name holds no deposit for its owner (whitelist or gateway names, released or claimed positions).
   * Reverts for a deposit in another asset than the native token: this market does not handle that case.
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

  //
  // Internals
  //

  function _isExpired(Request memory request) internal view returns (bool) {
    // solhint-disable-next-line not-rely-on-time
    return request.expiry <= block.timestamp;
  }

  function _depositMatches(uint256 tokenId, uint256 held) internal view returns (bool) {
    try this.depositOf(tokenId) returns (uint256 current) {
      return current == held;
    } catch {
      return false;
    }
  }

  function _ownerOf(uint256 tokenId) internal view returns (address owner_) {
    try IERC721(registrar).ownerOf(tokenId) returns (address o) {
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
    try IERC721(registrar).getApproved(tokenId) returns (address o) {
      operator = o;
    } catch {} // solhint-disable-line no-empty-blocks
    return operator == address(this) || IERC721(registrar).isApprovedForAll(who, address(this));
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
