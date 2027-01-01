// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

// TEST ONLY. Small stand-ins for USDC and the dotNS contracts, for the local tests of NameRent. Not for production.

contract RentMockUsdc {
  mapping(address => uint256) public balanceOf;
  /// An address the issuer froze: nothing in, nothing out.
  mapping(address => bool) public frozen;

  function freeze(address who, bool on) external {
    frozen[who] = on;
  }
  mapping(address => mapping(address => uint256)) public allowance;

  function mint(address to, uint256 n) external {
    balanceOf[to] += n;
  }

  function burn(address to) external {
    balanceOf[to] = 0;
  }

  function approve(address to, uint256 n) external returns (bool) {
    allowance[msg.sender][to] = n;
    return true;
  }

  function transfer(address to, uint256 n) external returns (bool) {
    require(!frozen[msg.sender] && !frozen[to], "frozen");
    balanceOf[msg.sender] -= n;
    balanceOf[to] += n;
    return true;
  }

  function transferFrom(address from, address to, uint256 n) external returns (bool) {
    require(!frozen[from] && !frozen[to], "frozen");
    allowance[from][msg.sender] -= n;
    balanceOf[from] -= n;
    balanceOf[to] += n;
    return true;
  }
}

/// Registrar, controller, registry, resolver and prices in one.
contract RentMockDotns {
  struct Registration {
    string label;
    address owner;
    bytes32 secret;
    bool reserved;
    uint256 maxPrice;
    uint256 pricingVersion;
  }

  bytes32 public immutable tld;
  uint256 public deposit = 10 ether;
  uint256 public moveFee;
  bool public hasClear;
  uint256 public clears;
  mapping(uint256 => address) private _owner;
  mapping(bytes32 => uint256) public commitments;
  /// dotNS refuses everything except reading (a fault or an update), or only some functions.
  bool public shut;
  mapping(bytes4 => bool) public shutFor;
  mapping(bytes32 => bytes) public contenthash;
  mapping(bytes32 => address) public resolver;
  mapping(bytes32 => address) public addressOf;
  mapping(bytes32 => mapping(string => string)) public text;

  constructor(bytes32 t) {
    tld = t;
  }

  function set(uint256 deposit_, uint256 moveFee_, bool clear_) external {
    (deposit, moveFee, hasClear) = (deposit_, moveFee_, clear_);
  }

  function price(string calldata) external view returns (uint256) {
    return deposit;
  }

  function commit(bytes32 c) external {
    require(commitments[c] == 0, "already there");
    commitments[c] = block.timestamp;
  }

  function makeCommitment(Registration calldata r) public pure returns (bytes32) {
    return keccak256(abi.encode(r.label, r.owner, r.secret, r.reserved, r.maxPrice, r.pricingVersion));
  }

  function refuse(bool all, bytes4 only, bool on) external {
    shut = all;
    if (only != 0) shutFor[only] = on;
  }

  modifier works() {
    require(!shut && !shutFor[msg.sig], "refused");
    _;
  }

  /// dotNS takes a name or a subname away.
  function revoke(bytes32 node) external {
    delete _owner[uint256(node)];
    delete subOwner[node];
  }

  function owner(bytes32 node) external view returns (address) {
    return subOwner[node] != address(0) ? subOwner[node] : _owner[uint256(node)];
  }

  function register(Registration calldata r) external payable works {
    bytes32 c = makeCommitment(r);
    require(commitments[c] != 0, "no commitment");
    delete commitments[c];
    require(msg.value == deposit, "wrong deposit");
    uint256 id = uint256(keccak256(abi.encodePacked(tld, keccak256(bytes(r.label)))));
    require(_owner[id] == address(0), "taken");
    _owner[id] = r.owner;
  }

  function ownerOf(uint256 id) public view returns (address o) {
    o = _owner[id];
    require(o != address(0), "no owner");
  }

  function transferFrom(address from, address to, uint256 id) external payable works {
    require(msg.sender == from && _owner[id] == from, "not owner");
    require(msg.value == moveFee, "wrong fee");
    _owner[id] = to;
  }

  function clear(bytes32 node) external works {
    require(hasClear, "no clear");
    require(msg.sender == _owner[uint256(node)], "not owner");
    clears++;
  }

  struct SubnodeRecord {
    bytes32 parentNode;
    string subLabel;
    string parentLabel;
    address owner;
    bool persist;
  }

  /// As in dotNS: the record of a subname keeps its own owner, also when the name above it moves.
  mapping(bytes32 => address) public subOwner;

  function setSubnodeOwner(SubnodeRecord calldata r) external works returns (bytes32 n) {
    require(msg.sender == _owner[uint256(r.parentNode)], "not owner");
    require(r.persist && keccak256(abi.encodePacked(tld, keccak256(bytes(r.parentLabel)))) == r.parentNode, "wrong parent");
    n = keccak256(abi.encodePacked(r.parentNode, keccak256(bytes(r.subLabel))));
    subOwner[n] = r.owner;
    delete resolver[n];
  }

  /// A name that governance granted: no deposit, straight to its owner.
  function grant(string calldata label, address to) external {
    _owner[uint256(keccak256(abi.encodePacked(tld, keccak256(bytes(label)))))] = to;
  }

  function _may(bytes32 node) private view returns (bool) {
    return msg.sender == _owner[uint256(node)] || msg.sender == subOwner[node];
  }

  function setResolver(bytes32 node, address r) external works {
    require(_may(node), "not owner");
    resolver[node] = r;
  }

  function setAddress(bytes32 node, address a) external works {
    require(_may(node), "not owner");
    addressOf[node] = a;
  }

  function setContenthash(bytes32 node, bytes calldata h) external works {
    require(_may(node), "not owner");
    contenthash[node] = h;
  }

  function setText(bytes32 node, string calldata k, string calldata v) external works {
    require(_may(node), "not owner");
    text[node][k] = v;
  }
}

/// A bidder that refuses coins, and one that tries to come in again while it is paid.
contract RentMockBidder {
  address public immutable rent;
  bool public open;
  bytes public again;
  bool public againWorked;

  constructor(address r) {
    rent = r;
  }

  function set(bool open_, bytes calldata again_) external {
    (open, again) = (open_, again_);
  }

  function go(address to, bytes calldata data) external payable {
    (bool ok, bytes memory out) = to.call{value: msg.value}(data);
    if (!ok) {
      assembly {
        revert(add(out, 32), mload(out))
      }
    }
  }

  receive() external payable {
    require(open, "no coins");
    if (again.length != 0) (againWorked, ) = rent.call(again);
  }
}
