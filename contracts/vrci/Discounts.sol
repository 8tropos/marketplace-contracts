// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title Discounts
/// @notice Discounts on the VRCI registration fee, 0.01% to 100%: per Polkadot account, or with a code for a campaign.
/// Every manager can change them alone. Only the owner (the VRCI multisig, through its account DD-Admin) decides who the
/// managers are. The contract holds no money, calls no other contract and has no upgrade. The app reads it and lowers
/// its own service fee; the marketplace (DotnsMarket) does not know this contract.
/// Accounts are Polkadot public keys (32 bytes), so every entry can be shown as a normal Polkadot address.
contract Discounts {
  struct Entry {
    bytes32 account;
    uint16 bps;
  }

  struct Code {
    /// keccak256 of the code text in capitals. The text itself is not on the chain before somebody shares it.
    bytes32 id;
    uint16 bps;
    /// The code stops at this time (seconds); 0: no end.
    uint40 endsAt;
    /// The code works for this many names in total; 0: no limit.
    uint32 maxNames;
    /// Names registered with it.
    uint32 used;
  }

  /// 100% in basis points.
  uint16 public constant MAX_BPS = 10_000;
  /// Most accounts in one `set`, and most names in one `redeem`.
  uint256 public constant MAX_BATCH = 50;
  /// Most managers.
  uint256 public constant MAX_MANAGERS = 20;

  address public owner;
  /// May take over by calling acceptOwnership; zero when there is no handover.
  address public pendingOwner;

  bytes32[] private _managers;
  mapping(address => bool) public isManager;

  Entry[] private _entries;
  /// Position in `_entries` plus one; zero means: not in the list.
  mapping(bytes32 => uint256) private _position;

  Code[] private _codes;
  /// Position in `_codes` plus one; zero means: no such code.
  mapping(bytes32 => uint256) private _codePosition;

  event DiscountSet(bytes32 indexed account, uint16 bps);
  event CodeSet(bytes32 indexed id, uint16 bps, uint40 endsAt, uint32 maxNames);
  event CodeUsed(bytes32 indexed id, address indexed account, uint32 names, uint32 used);
  event ManagersSet(bytes32[] managers);
  event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
  event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

  error NotOwner();
  error NotManager();
  error NotPendingOwner();
  error ZeroOwner();
  error ZeroAccount();
  error TwiceManager();
  error TooHigh(uint16 bps);
  error BadBatch();
  error UnknownCode();
  error CodeEnded();
  error CodeFull(uint32 left);
  error CodeChanged(uint16 bps);

  modifier onlyOwner() {
    if (msg.sender != owner) revert NotOwner();
    _;
  }

  modifier onlyManager() {
    if (!isManager[msg.sender] && msg.sender != owner) revert NotManager();
    _;
  }

  constructor(address owner_, bytes32[] memory managers_, bytes32[] memory accounts, uint16[] memory bps) {
    if (owner_ == address(0)) revert ZeroOwner();
    if (accounts.length != bps.length) revert BadBatch();
    owner = owner_;
    emit OwnershipTransferred(address(0), owner_);
    _setManagers(managers_);
    for (uint256 i = 0; i < accounts.length; i++) _set(accounts[i], bps[i]);
  }

  // ---------- who may change the discounts

  /// @notice Replace the whole list of managers, for example after a change of the members of the multisig.
  function setManagers(bytes32[] calldata managers_) external onlyOwner {
    _setManagers(managers_);
  }

  function _setManagers(bytes32[] memory next) private {
    if (next.length > MAX_MANAGERS) revert BadBatch();
    for (uint256 i = 0; i < _managers.length; i++) delete isManager[addressOf(_managers[i])];
    delete _managers;
    for (uint256 i = 0; i < next.length; i++) {
      if (next[i] == bytes32(0)) revert ZeroAccount();
      address a = addressOf(next[i]);
      if (isManager[a]) revert TwiceManager();
      isManager[a] = true;
      _managers.push(next[i]);
    }
    emit ManagersSet(next);
  }

  /// @notice The managers, as public keys.
  function managers() external view returns (bytes32[] memory) {
    return _managers;
  }

  /// @notice The address of a Polkadot account in contract calls (pallet-revive): the end of the hash of its key, or for
  /// an account made from an Ethereum address (key ends in twelve bytes 0xEE) that address itself.
  function addressOf(bytes32 account) public pure returns (address) {
    if (uint96(uint256(account)) == 0xEEEEEEEEEEEEEEEEEEEEEEEE) return address(bytes20(account));
    return address(uint160(uint256(keccak256(abi.encodePacked(account)))));
  }

  // ---------- discount per account

  /// @notice Set the discount of one or more accounts. 0 takes an account off the list.
  function set(bytes32[] calldata accounts, uint16[] calldata bps) external onlyManager {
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
    uint256 n = _part(_entries.length, from, size);
    out = new Entry[](n);
    for (uint256 i = 0; i < n; i++) out[i] = _entries[from + i];
  }

  // ---------- codes

  /// @notice Make a code or change it (what was used stays counted). 0% removes it.
  function setCode(bytes32 id, uint16 bps, uint40 endsAt, uint32 maxNames) external onlyManager {
    if (id == bytes32(0)) revert UnknownCode();
    if (bps > MAX_BPS) revert TooHigh(bps);
    uint256 pos = _codePosition[id];
    if (bps == 0) {
      if (pos == 0) revert UnknownCode();
      Code memory last = _codes[_codes.length - 1];
      if (last.id != id) {
        _codes[pos - 1] = last;
        _codePosition[last.id] = pos;
      }
      _codes.pop();
      delete _codePosition[id];
    } else if (pos != 0) {
      Code storage c = _codes[pos - 1];
      c.bps = bps;
      c.endsAt = endsAt;
      c.maxNames = maxNames;
    } else {
      _codes.push(Code(id, bps, endsAt, maxNames, 0));
      _codePosition[id] = _codes.length;
    }
    emit CodeSet(id, bps, endsAt, maxNames);
  }

  /// @notice Count the use of a code. The app calls this in the same all-or-nothing batch as the registration and the
  /// payment, with the discount the user saw: a code that ended, is used up or changed stops the whole batch.
  /// At most MAX_BATCH names at once, so nobody can bring the count of a code without a limit to its end.
  function redeem(bytes32 id, uint32 names, uint16 bps) external {
    if (names == 0 || names > MAX_BATCH) revert BadBatch();
    uint256 pos = _codePosition[id];
    if (pos == 0) revert UnknownCode();
    Code storage c = _codes[pos - 1];
    if (c.endsAt != 0 && block.timestamp >= c.endsAt) revert CodeEnded();
    if (c.bps != bps) revert CodeChanged(c.bps);
    if (c.maxNames != 0) {
      uint32 left = c.maxNames > c.used ? c.maxNames - c.used : 0;
      if (names > left) revert CodeFull(left);
    }
    c.used += names;
    emit CodeUsed(id, msg.sender, names, c.used);
  }

  /// @notice One code; all zero when it does not exist.
  function codeOf(bytes32 id) external view returns (Code memory out) {
    uint256 pos = _codePosition[id];
    if (pos != 0) out = _codes[pos - 1];
  }

  /// @notice Number of codes.
  function codeCount() external view returns (uint256) {
    return _codes.length;
  }

  /// @notice Part of the codes, for reading them page by page.
  function codePage(uint256 from, uint256 size) external view returns (Code[] memory out) {
    uint256 n = _part(_codes.length, from, size);
    out = new Code[](n);
    for (uint256 i = 0; i < n; i++) out[i] = _codes[from + i];
  }

  function _part(uint256 total, uint256 from, uint256 size) private pure returns (uint256) {
    if (from >= total) return 0;
    return size < total - from ? size : total - from;
  }

  // ---------- owner

  /// @notice Step 1 of a handover: nothing changes until the new owner accepts. The zero address cancels it.
  function transferOwnership(address newOwner) external onlyOwner {
    pendingOwner = newOwner;
    emit OwnershipTransferStarted(owner, newOwner);
  }

  /// @notice Step 2: the new owner takes over.
  function acceptOwnership() external {
    if (msg.sender != pendingOwner) revert NotPendingOwner();
    emit OwnershipTransferred(owner, msg.sender);
    owner = msg.sender;
    delete pendingOwner;
  }
}
