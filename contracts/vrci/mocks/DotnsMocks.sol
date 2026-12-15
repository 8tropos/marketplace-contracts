// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

// TEST ONLY. Minimal stand-ins for the dotNS registrar, name escrow and registry, to test the paths
// that cannot be reached with the real dotNS on Paseo: transfer fee, soulbound names, records clear,
// a deposit that does not move, and a transfer that does not happen. Not for production.

contract MockEscrow {
  struct ReleasePosition {
    address recipient;
    address asset;
    uint256 amount;
    uint64 withdrawAvailableAt;
    bool released;
    bool claimed;
    uint64 redeemableUntil;
  }
  mapping(uint256 => ReleasePosition) internal _p;
  bool public follow = true; // the deposit moves with the name (real dotNS behaviour)

  function setPosition(uint256 id, address recipient, address asset, uint256 amount) external {
    _p[id] = ReleasePosition(recipient, asset, amount, 0, false, false, 0);
  }
  function setFollow(bool f) external { follow = f; }
  function rebind(uint256 id, address to) external { if (follow) _p[id].recipient = to; }
  function getReleasePosition(uint256 id) external view returns (ReleasePosition memory) { return _p[id]; }
}

contract MockRegistry {
  uint256 public mode; // 0 = clear does not exist (reverts), 1 = clear works, 2 = clear works but costs a lot
  uint256 public burn = 3000;
  mapping(bytes32 => uint256) public clearedCount;
  uint256 private _sink;

  function setMode(uint256 m, uint256 b) external { mode = m; burn = b; }
  function clear(bytes32 node) external {
    require(mode != 0, "no clear");
    if (mode == 2) {
      for (uint256 i; i < burn; ++i) { _sink = uint256(keccak256(abi.encode(_sink, i))); }
    }
    clearedCount[node] += 1;
  }
}

contract MockRegistrar {
  mapping(uint256 => address) internal _owner;
  mapping(uint256 => address) internal _approved;
  mapping(address => mapping(address => bool)) internal _operator;
  mapping(uint256 => uint256) public fee;
  mapping(uint256 => bool) public soulbound;
  bool public lie; // when true, a transfer takes the money but does not move the name
  MockEscrow public immutable escrow;

  constructor(MockEscrow e) { escrow = e; }

  function supportsInterface(bytes4 id) external pure returns (bool) { return id == 0x80ac58cd || id == 0x01ffc9a7; }
  function mint(address to, uint256 id) external { _owner[id] = to; }
  function setFee(uint256 id, uint256 f) external { fee[id] = f; }
  function setSoulbound(uint256 id, bool s) external { soulbound[id] = s; }
  function setLie(bool l) external { lie = l; }

  function ownerOf(uint256 id) external view returns (address o) { o = _owner[id]; require(o != address(0), "no owner"); }
  function getApproved(uint256 id) external view returns (address) { return _approved[id]; }
  function isApprovedForAll(address o, address op) external view returns (bool) { return _operator[o][op]; }
  function approve(address to, uint256 id) external { require(msg.sender == _owner[id], "not owner"); _approved[id] = to; }
  function setApprovalForAll(address op, bool ok) external { _operator[msg.sender][op] = ok; }
  // v5 tests: 0 = normal quote, 1 = fails with an error message, 2 = fails without error data (function missing),
  // 3 = burns all gas it gets (out of gas)
  uint256 public quoteMode;
  function setQuoteMode(uint256 m) external { quoteMode = m; }
  function quoteTransferFee(uint256 id, address) external view returns (uint256) {
    if (quoteMode == 1) revert("quote broken");
    if (quoteMode == 2) { assembly { revert(0, 0) } }
    if (quoteMode == 3) { uint256 x; while (true) { x = uint256(keccak256(abi.encode(x))); } }
    return fee[id];
  }
  function isSoulbound(uint256 id) external view returns (bool) { return soulbound[id]; }

  function safeTransferFrom(address from, address to, uint256 id) external payable {
    require(_owner[id] == from, "wrong from");
    require(msg.sender == from || _approved[id] == msg.sender || _operator[from][msg.sender], "not allowed");
    require(!soulbound[id], "soulbound");
    require(msg.value == fee[id], "wrong fee");
    if (lie) return;
    _approved[id] = address(0);
    _owner[id] = to;
    escrow.rebind(id, to);
  }
  function transferFrom(address from, address to, uint256 id) external { require(msg.sender == from, "only owner"); _owner[id] = to; _approved[id] = address(0); escrow.rebind(id, to); }
}
