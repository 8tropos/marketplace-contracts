// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title NameLink
/// @notice Holds the dotNS names of the rental service and is the only part that talks to dotNS. NameRent decides, this
/// contract carries out. It is separate because dotNS itself can change: NameRent can move the names to a new NameLink
/// after a waiting time, while the leases and the permissions of the tenants stay where they are.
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
}

interface IDotnsPriceLink {
  function price(string calldata label) external view returns (uint256);
}

contract NameLink {
  /// Most different text records on one name. Keeps wiping a name affordable, whatever a tenant wrote.
  uint256 public constant MAX_KEYS = 12;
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

  error NotCore();
  error NotRegistered();
  error TooManyKeys();
  error TooLong();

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
    if (registry.resolver(node) != address(addresses)) registry.setResolver(node, address(addresses));
    addresses.setAddress(node, to);
  }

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
