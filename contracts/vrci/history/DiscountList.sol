// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title DiscountList
/// @notice A public list: which Polkadot account gets which discount on the VRCI registration fee (0.01% to 100%).
/// One account, the owner, keeps the list. The contract holds no money, calls no other contract and has no upgrade.
/// The app reads the list and lowers its own service fee; the marketplace (DotnsMarket) does not know this contract.
/// Accounts are Polkadot public keys (32 bytes), so every entry can be shown as a normal Polkadot address.
contract DiscountList {
  struct Entry {
    bytes32 account;
    uint16 bps;
  }

  /// 100% in basis points.
  uint16 public constant MAX_BPS = 10_000;
  /// Most accounts in one `set`.
  uint256 public constant MAX_BATCH = 50;

  address public owner;
  /// May take over the list by calling acceptOwnership; zero when there is no handover.
  address public pendingOwner;

  Entry[] private _entries;
  /// Position in `_entries` plus one; zero means: not in the list.
  mapping(bytes32 => uint256) private _position;

  event DiscountSet(bytes32 indexed account, uint16 bps);
  event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
  event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

  error NotOwner();
  error NotPendingOwner();
  error ZeroOwner();
  error ZeroAccount();
  error TooHigh(uint16 bps);
  error BadBatch();

  modifier onlyOwner() {
    if (msg.sender != owner) revert NotOwner();
    _;
  }

  constructor(address owner_) {
    if (owner_ == address(0)) revert ZeroOwner();
    owner = owner_;
    emit OwnershipTransferred(address(0), owner_);
  }

  /// @notice Set the discount of one or more accounts. 0 takes an account off the list.
  function set(bytes32[] calldata accounts, uint16[] calldata bps) external onlyOwner {
    uint256 n = accounts.length;
    if (n == 0 || n > MAX_BATCH || n != bps.length) revert BadBatch();
    for (uint256 i = 0; i < n; i++) _set(accounts[i], bps[i]);
  }

  function _set(bytes32 account, uint16 bps) private {
    if (account == bytes32(0)) revert ZeroAccount();
    if (bps > MAX_BPS) revert TooHigh(bps);
    uint256 pos = _position[account];
    if (bps == 0) {
      if (pos != 0) {
        // The last entry takes the free place.
        Entry memory last = _entries[_entries.length - 1];
        if (last.account != account) {
          _entries[pos - 1] = last;
          _position[last.account] = pos;
        }
        _entries.pop();
        delete _position[account];
      }
    } else if (pos != 0) {
      _entries[pos - 1].bps = bps;
    } else {
      _entries.push(Entry(account, bps));
      _position[account] = _entries.length;
    }
    emit DiscountSet(account, bps);
  }

  /// @notice Discount of an account in basis points; 0 when it is not in the list.
  function discountOf(bytes32 account) external view returns (uint16) {
    uint256 pos = _position[account];
    return pos == 0 ? 0 : _entries[pos - 1].bps;
  }

  /// @notice Number of accounts in the list.
  function count() external view returns (uint256) {
    return _entries.length;
  }

  /// @notice Part of the list, for reading it page by page. The order can change when an account is taken off.
  function page(uint256 from, uint256 size) external view returns (Entry[] memory out) {
    uint256 total = _entries.length;
    if (from >= total) return new Entry[](0);
    uint256 n = size < total - from ? size : total - from;
    out = new Entry[](n);
    for (uint256 i = 0; i < n; i++) out[i] = _entries[from + i];
  }

  /// @notice Step 1 of a handover: nothing changes until the new owner accepts. The zero address cancels it.
  function transferOwnership(address newOwner) external onlyOwner {
    pendingOwner = newOwner;
    emit OwnershipTransferStarted(owner, newOwner);
  }

  /// @notice Step 2: the new owner takes over the list.
  function acceptOwnership() external {
    if (msg.sender != pendingOwner) revert NotPendingOwner();
    emit OwnershipTransferred(owner, msg.sender);
    owner = msg.sender;
    delete pendingOwner;
  }
}
