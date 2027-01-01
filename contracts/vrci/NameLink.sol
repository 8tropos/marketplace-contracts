// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title NameLink
/// @notice Holds the dotNS names of the rental service and is the only part that talks to dotNS. NameRent decides, this
/// contract carries out. It is separate because dotNS itself can change: NameRent can move the names to a new NameLink
/// after a waiting time, while the leases and the permissions of the tenants stay where they are.
/// Subnames (shop.name.dot) always belong to this contract, never to a tenant: dotNS lets the owner of a subname keep it
/// when the name above it gets someone else. The tenant, and the website service, set what a subname shows.
/// Uses only dotNS functions that exist in 1.1.0 (Polkadot) and 2.0.1 (Paseo). `clear` (2.0) is tried, never needed.

interface IDotnsControllerLink {
  struct Registration {
    string label;
    address owner;
    bytes32 secret;
    bool reserved;
    uint256 maxPrice;
    uint256 pricingVersion;
  }

  function register(Registration calldata r) external payable;
}

interface IDotnsRegistrarLink {
  function ownerOf(uint256 id) external view returns (address);
  function transferFrom(address from, address to, uint256 id) external payable;
}

interface IDotnsRegistryLink {
  struct SubnodeRecord {
    bytes32 parentNode;
    string subLabel;
    string parentLabel;
    address owner;
    bool persist;
  }

  function setSubnodeOwner(SubnodeRecord calldata r) external returns (bytes32);
  function resolver(bytes32 node) external view returns (address);
  function setResolver(bytes32 node, address resolver) external;
  function clear(bytes32 node) external;
}

interface IDotnsResolverLink {
  function setContenthash(bytes32 node, bytes calldata hash) external;
  function setText(bytes32 node, string calldata key, string calldata value) external;
}

interface IDotnsAddressLink {
  function setAddress(bytes32 node, address value) external;
  function addressOf(bytes32 node) external view returns (address);
}

interface IDotnsPriceLink {
  function price(string calldata label) external view returns (uint256);
}

interface INameRentLink {
  function tenantOf(bytes32 node) external view returns (address tenant, uint32 round, bool blocked);
  function web() external view returns (address);
}

contract NameLink {
  struct Sub {
    string label;
    /// Set by the website service: it goes when the website goes.
    bool web;
  }

  /// Most different text records on one name. Keeps wiping a name affordable, whatever a tenant wrote.
  uint256 public constant MAX_KEYS = 12;
  /// Most subnames on one name, for the same reason: taking a name back must fit in one transaction. Measured on Paseo
  /// (1 January 2027): 4.8 MB of proof for 12 texts of the longest kind, 0.27 MB per subname, and the chain takes 8 MB.
  uint256 public constant MAX_SUBS = 6;
  uint256 public constant MAX_KEY_BYTES = 64;
  uint256 public constant MAX_TEXT_BYTES = 512;
  uint256 public constant MAX_HASH_BYTES = 128;

  address public immutable core;
  bytes32 public immutable tldNode;
  IDotnsControllerLink public immutable controller;
  IDotnsRegistrarLink public immutable registrar;
  IDotnsRegistryLink public immutable registry;
  IDotnsResolverLink public immutable resolver;
  IDotnsPriceLink public immutable prices;
  IDotnsAddressLink public immutable addresses;

  mapping(bytes32 => string[]) private _keys;
  mapping(bytes32 => mapping(string => bool)) private _known;
  mapping(bytes32 => Sub[]) private _subs;

  event SubSet(bytes32 indexed node, string sub, bytes hash, bool web);

  error NotCore();
  error NotRegistered();
  error TooManyKeys();
  error TooLong();
  error NotTenant();
  error IsBlocked();
  error TooManySubs();
  error NoSuchSub();

  modifier onlyCore() {
    if (msg.sender != core) revert NotCore();
    _;
  }

  /// @param c controller, registrar, registry, content resolver, price rules, address resolver
  constructor(address core_, bytes32 tldNode_, address[6] memory c) {
    core = core_;
    tldNode = tldNode_;
    controller = IDotnsControllerLink(c[0]);
    registrar = IDotnsRegistrarLink(c[1]);
    registry = IDotnsRegistryLink(c[2]);
    resolver = IDotnsResolverLink(c[3]);
    prices = IDotnsPriceLink(c[4]);
    addresses = IDotnsAddressLink(c[5]);
  }

  function nodeOf(string calldata label) external view returns (bytes32) {
    return keccak256(abi.encodePacked(tldNode, keccak256(bytes(label))));
  }

  /// @notice The dotNS deposit for this name today.
  function depositOf(string calldata label) external view returns (uint256) {
    return prices.price(label);
  }

  function holds(bytes32 node) public view returns (bool) {
    try registrar.ownerOf(uint256(node)) returns (address o) {
      return o == address(this);
    } catch {
      return false;
    }
  }

  function keysOf(bytes32 node) external view returns (string[] memory) {
    return _keys[node];
  }

  function register(bytes32 node, string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) external payable onlyCore {
    controller.register{value: msg.value}(IDotnsControllerLink.Registration(label, address(this), secret, false, maxPrice, version));
    if (!holds(node)) revert NotRegistered();
  }

  /// @notice Where payments to the name go. Without this they would go to the owner of the name: this contract.
  function point(bytes32 node, address to) external onlyCore {
    _point(node, to);
    Sub[] storage s = _subs[node];
    for (uint256 i = 0; i < s.length; i++) _point(subNode(node, s[i].label), to);
  }

  function _point(bytes32 node, address to) private {
    if (registry.resolver(node) != address(addresses)) registry.setResolver(node, address(addresses));
    addresses.setAddress(node, to);
  }

  // ---------- subnames ----------

  function subNode(bytes32 node, string memory sub) public pure returns (bytes32) {
    return keccak256(abi.encodePacked(node, keccak256(bytes(sub))));
  }

  function subsOf(bytes32 node) external view returns (Sub[] memory) {
    return _subs[node];
  }

  /// @notice What a subname shows; an empty hash removes it. Only the tenant or the website service of that moment.
  /// @param label the name itself, without what comes after the dot; dotNS checks that it belongs to `node`
  function setSub(bytes32 node, string calldata label, string calldata sub, bytes calldata hash) external {
    (address tenant, , bool blocked) = INameRentLink(core).tenantOf(node);
    bool web = msg.sender == INameRentLink(core).web();
    if (!web && (tenant == address(0) || msg.sender != tenant)) revert NotTenant();
    if (hash.length > MAX_HASH_BYTES || bytes(sub).length > 63) revert TooLong();
    Sub[] storage s = _subs[node];
    uint256 i = 0;
    while (i < s.length && keccak256(bytes(s[i].label)) != keccak256(bytes(sub))) i++;
    if (hash.length == 0) {
      if (i == s.length) revert NoSuchSub();
      _removeSub(node, i);
    } else {
      if (blocked) revert IsBlocked();
      bytes32 n = subNode(node, sub);
      if (i == s.length) {
        if (i >= MAX_SUBS) revert TooManySubs();
        s.push(Sub(sub, web));
        registry.setSubnodeOwner(IDotnsRegistryLink.SubnodeRecord(node, sub, label, address(this), true));
        _point(n, addresses.addressOf(node));
      } else {
        s[i].web = web;
      }
      resolver.setContenthash(n, hash);
    }
    emit SubSet(node, sub, hash, web);
  }

  /// @notice The website ended: take away its subnames. What the tenant set stays.
  function clearWebSubs(bytes32 node) external {
    if (msg.sender != INameRentLink(core).web()) revert NotCore();
    for (uint256 i = _subs[node].length; i > 0; i--) if (_subs[node][i - 1].web) _removeSub(node, i - 1);
  }

  function _removeSub(bytes32 node, uint256 i) private {
    Sub[] storage s = _subs[node];
    bytes32 n = subNode(node, s[i].label);
    resolver.setContenthash(n, "");
    addresses.setAddress(n, address(0));
    if (i != s.length - 1) s[i] = s[s.length - 1];
    s.pop();
  }

  // ---------- what the name itself shows ----------

  function setContenthash(bytes32 node, bytes calldata hash) external onlyCore {
    if (hash.length > MAX_HASH_BYTES) revert TooLong();
    resolver.setContenthash(node, hash);
  }

  function setText(bytes32 node, string calldata key, string calldata value) external onlyCore {
    if (bytes(key).length > MAX_KEY_BYTES || bytes(value).length > MAX_TEXT_BYTES) revert TooLong();
    if (!_known[node][key]) {
      if (_keys[node].length >= MAX_KEYS) revert TooManyKeys();
      _known[node][key] = true;
      _keys[node].push(key);
    }
    resolver.setText(node, key, value);
  }

  /// @notice Remove everything a tenant wrote, one by one, so it also works where dotNS has no `clear`.
  function wipe(bytes32 node) external onlyCore {
    for (uint256 i = _subs[node].length; i > 0; i--) _removeSub(node, i - 1);
    resolver.setContenthash(node, "");
    addresses.setAddress(node, address(0));
    string[] storage k = _keys[node];
    for (uint256 i = k.length; i > 0; i--) {
      string memory key = k[i - 1];
      resolver.setText(node, key, "");
      delete _known[node][key];
      k.pop();
    }
    (bool ok, ) = address(registry).call(abi.encodeCall(IDotnsRegistryLink.clear, (node)));
    ok; // dotNS 1.1.0 has no such function
  }

  /// @notice Hand a name over: to a new NameLink, or to a tenant when the service closes.
  function move(bytes32 node, address to) external payable onlyCore {
    registrar.transferFrom{value: msg.value}(address(this), to, uint256(node));
  }
}
