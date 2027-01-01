// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title NameLink
/// @notice Holds the dotNS names of the rental service and is the only part that talks to dotNS. NameRent decides, this
/// contract carries out. It is separate because dotNS itself can change: NameRent can move the names to a new NameLink
/// after a waiting time, while the leases and the permissions of the tenants stay where they are.
/// Subnames (shop.name.dot) always belong to this contract, never to a tenant: dotNS lets the owner of a subname keep it
/// when the name above it gets someone else. The tenant, and the website service, set what a subname shows.
/// Uses only dotNS functions that exist in 1.1.0 (Polkadot) and 2.0.1 (Paseo). `clear` (2.0) is tried, never needed.
/// Taking something off a name is an attempt per part: what dotNS refuses stays on the list (`clean`) and can be tried again,
/// it never holds up the rest. Putting something on a name is refused as a whole.

interface IDotnsControllerLink {
  struct Registration {
    string label;
    address owner;
    bytes32 secret;
    bool reserved;
    uint256 maxPrice;
    uint256 pricingVersion;
  }

  function makeCommitment(Registration calldata r) external view returns (bytes32);
  function commit(bytes32 commitment) external;
  function commitments(bytes32 commitment) external view returns (uint256);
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
  function owner(bytes32 node) external view returns (address);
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

interface INameWebLink {
  function isOn(bytes32 node) external view returns (bool);
}

contract NameLink {
  struct Sub {
    string label;
    /// The website service that set it: it goes when the website goes. 0: the tenant set it.
    address by;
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
  /// dotNS refused to empty the website or the address of the name itself.
  mapping(bytes32 => bool) private _left;
  /// Commitments of step 1 that went through here (`commit`).
  mapping(bytes32 => bool) private _mine;

  event SubSet(bytes32 indexed node, string sub, bytes hash, bool web);
  /// dotNS refused to take something off a name; `what` is the dotNS function.
  event Refused(bytes32 indexed node, bytes4 what);

  error NotCore();
  error NotRegistered();
  error TooManyKeys();
  error TooLong();
  error NotTenant();
  error IsBlocked();
  error TooManySubs();
  error NoSuchSub();
  error NotYours();
  error NotClean();
  error InUse();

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

  /// @notice Is nothing of an earlier tenant left on this name, as far as this contract knows?
  function clean(bytes32 node) public view returns (bool) {
    return !_left[node] && _subs[node].length == 0 && _keys[node].length == 0;
  }

  // ---------- registering ----------

  function _registration(string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) private view returns (IDotnsControllerLink.Registration memory) {
    return IDotnsControllerLink.Registration(label, address(this), secret, false, maxPrice, version);
  }

  /// @notice Step 1 of a registration. Anybody may call this. The same as at dotNS itself, but remembered here, so a stranger
  /// who sends step 2 of a tenant to dotNS first cannot keep the tenant from the name.
  function commit(bytes32 commitment) external {
    try controller.commit(commitment) {} catch {
      // Somebody did this step for the tenant: fine, as long as it is there.
      if (controller.commitments(commitment) == 0) revert NotRegistered();
    }
    _mine[commitment] = true;
  }

  /// @notice Did somebody else already send this very registration to dotNS, so the name is here? Only a registration
  /// uses up a commitment.
  function claim(bytes32 node, string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) external onlyCore returns (bool) {
    bytes32 c = controller.makeCommitment(_registration(label, secret, maxPrice, version));
    if (!_mine[c]) return false;
    delete _mine[c];
    return controller.commitments(c) == 0 && holds(node);
  }

  function register(bytes32 node, string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) external payable onlyCore {
    controller.register{value: msg.value}(_registration(label, secret, maxPrice, version));
    if (!holds(node)) revert NotRegistered();
  }

  // ---------- where payments go ----------

  /// @notice Where payments to the name go. Without this they would go to the owner of the name: this contract. A subname
  /// that dotNS no longer lets us change never holds this up.
  function point(bytes32 node, address to) external onlyCore {
    _point(node, to);
    Sub[] storage s = _subs[node];
    for (uint256 i = 0; i < s.length; i++) {
      bytes32 n = subNode(node, s[i].label);
      if (registry.resolver(n) != address(addresses)) _try(node, address(registry), abi.encodeCall(IDotnsRegistryLink.setResolver, (n, address(addresses))));
      _try(node, address(addresses), abi.encodeCall(IDotnsAddressLink.setAddress, (n, to)));
    }
  }

  function _point(bytes32 node, address to) private {
    if (registry.resolver(node) != address(addresses)) registry.setResolver(node, address(addresses));
    addresses.setAddress(node, to);
  }

  function _try(bytes32 node, address at, bytes memory data) private returns (bool ok) {
    (ok, ) = at.call(data);
    if (!ok) emit Refused(node, bytes4(data));
  }

  // ---------- subnames ----------

  function subNode(bytes32 node, string memory sub) public pure returns (bytes32) {
    return keccak256(abi.encodePacked(node, keccak256(bytes(sub))));
  }

  function subsOf(bytes32 node) external view returns (Sub[] memory) {
    return _subs[node];
  }

  /// @notice What a subname shows; an empty hash removes it. Only the tenant or the website service of that moment, and never
  /// one of the other: the tenant can only change one of the service when the website is gone.
  /// @param label the name itself, without what comes after the dot; dotNS checks that it belongs to `node`
  function setSub(bytes32 node, string calldata label, string calldata sub, bytes calldata hash) external {
    (address tenant, , bool blocked) = INameRentLink(core).tenantOf(node);
    address service = INameRentLink(core).web();
    bool web = msg.sender == service;
    if (!web && (tenant == address(0) || msg.sender != tenant)) revert NotTenant();
    if (hash.length > MAX_HASH_BYTES || bytes(sub).length > 63) revert TooLong();
    Sub[] storage s = _subs[node];
    uint256 i = 0;
    while (i < s.length && keccak256(bytes(s[i].label)) != keccak256(bytes(sub))) i++;
    if (i < s.length) {
      address by = s[i].by;
      if (web ? by == address(0) : by != address(0) && by == service && INameWebLink(by).isOn(node)) revert NotYours();
    }
    if (hash.length == 0) {
      if (i == s.length) revert NoSuchSub();
      if (!_removeSub(node, i)) revert NotClean();
    } else {
      if (blocked) revert IsBlocked();
      bytes32 n = subNode(node, sub);
      if (i == s.length) {
        if (i >= MAX_SUBS) revert TooManySubs();
        s.push(Sub(sub, web ? service : address(0)));
        registry.setSubnodeOwner(IDotnsRegistryLink.SubnodeRecord(node, sub, label, address(this), true));
        _point(n, addresses.addressOf(node));
      } else {
        s[i].by = web ? service : address(0);
      }
      resolver.setContenthash(n, hash);
    }
    emit SubSet(node, sub, hash, web);
  }

  /// @notice The website ended: a website service takes away its own subnames. What the tenant set stays.
  function clearWebSubs(bytes32 node) external {
    Sub[] storage s = _subs[node];
    for (uint256 i = s.length; i > 0; i--) if (s[i - 1].by == msg.sender) _removeSub(node, i - 1);
  }

  /// Empty a subname and forget it. What dotNS refuses stays on the list, unless the subname is no longer ours.
  function _removeSub(bytes32 node, uint256 i) private returns (bool) {
    Sub[] storage s = _subs[node];
    bytes32 n = subNode(node, s[i].label);
    bool ok = _try(node, address(resolver), abi.encodeCall(IDotnsResolverLink.setContenthash, (n, "")));
    ok = _try(node, address(addresses), abi.encodeCall(IDotnsAddressLink.setAddress, (n, address(0)))) && ok;
    if (!ok && _ours(n)) return false;
    _forget(s, i);
    return true;
  }

  function _ours(bytes32 n) private view returns (bool) {
    try registry.owner(n) returns (address o) {
      return o == address(this);
    } catch {
      return true;
    }
  }

  function _forget(Sub[] storage s, uint256 i) private {
    if (i != s.length - 1) s[i] = s[s.length - 1];
    s.pop();
  }

  function _wipeSubs(bytes32 node) private {
    for (uint256 i = _subs[node].length; i > 0; i--) _removeSub(node, i - 1);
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

  /// @notice Remove everything a tenant wrote, one by one, so it also works where dotNS has no `clear`. Returns whether
  /// everything is gone.
  function wipe(bytes32 node) external onlyCore returns (bool) {
    return _wipe(node);
  }

  /// @notice Try again to empty a name that nobody rents. Anybody may call this.
  function wipeAgain(bytes32 node) external {
    (address tenant, , ) = INameRentLink(core).tenantOf(node);
    if (tenant != address(0) || clean(node)) revert InUse();
    _wipe(node);
  }

  function _wipe(bytes32 node) private returns (bool) {
    _wipeSubs(node);
    bool ok = _try(node, address(resolver), abi.encodeCall(IDotnsResolverLink.setContenthash, (node, "")));
    ok = _try(node, address(addresses), abi.encodeCall(IDotnsAddressLink.setAddress, (node, address(0)))) && ok;
    string[] storage k = _keys[node];
    for (uint256 i = k.length; i > 0; i--) {
      string memory key = k[i - 1];
      if (_try(node, address(resolver), abi.encodeCall(IDotnsResolverLink.setText, (node, key, "")))) _forgetKey(node, i - 1, key);
    }
    (bool cleared, ) = address(registry).call(abi.encodeCall(IDotnsRegistryLink.clear, (node)));
    if (cleared) {
      // dotNS 2.0: all of it is gone at once, the subnames too. dotNS 1.1.0 has no such function.
      ok = true;
      for (uint256 i = k.length; i > 0; i--) _forgetKey(node, i - 1, k[i - 1]);
      delete _subs[node];
    }
    if (_left[node] == ok) _left[node] = !ok;
    return clean(node);
  }

  function _forgetKey(bytes32 node, uint256 i, string memory key) private {
    string[] storage k = _keys[node];
    delete _known[node][key];
    if (i != k.length - 1) k[i] = k[k.length - 1];
    k.pop();
  }

  /// @notice Hand a name over, without subnames: to a new NameLink, or to a tenant when the service closes.
  function move(bytes32 node, address to) external payable onlyCore {
    _wipeSubs(node);
    registrar.transferFrom{value: msg.value}(address(this), to, uint256(node));
  }
}
