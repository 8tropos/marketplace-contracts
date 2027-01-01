// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title NameWeb
/// @notice The website of a rented name, as a subscription next to the rent (NameRent). The tenant pays per month or per
/// year in USDC or dotUSD, one for one, with a permission for this contract alone.
/// - Price: a fixed part, that never changes while the website runs, and a storage part for everybody that follows what
///   the network charges. A new storage part is announced NOTICE in advance and counts from the next period. It has no
///   maximum: a tenant who does not want it stops in time.
/// - Storage fee: once per new website, in the coin of the network, for its storage account.
/// - The first payment and the storage fee wait here until the page is on the name. If that never happens the tenant
///   gets everything back.
/// - The publisher (a server) can put a page on a name with a running website, and refuse a new order. It cannot take
///   money, except the storage fee once the page is there: it paid the network for it.
/// - Subnames (shop.name.dot) are part of the website and cost nothing extra.
/// - When the lease ends, the website ends.

interface IERC20Web {
  function transfer(address to, uint256 amount) external returns (bool);
  function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface INameRent {
  function tenantOf(bytes32 node) external view returns (address tenant, uint32 round, bool blocked);
  function setWebsite(bytes32 node, bytes calldata hash) external;
  function owner() external view returns (address);
  function feeTo() external view returns (address);
  function linkOf(bytes32 node) external view returns (INameLinkWeb);
}

interface INameLinkWeb {
  function setSub(bytes32 node, string calldata label, string calldata sub, bytes calldata hash) external;
  function clearWebSubs(bytes32 node) external;
}

contract NameWeb {
  struct Rates {
    uint128 month;
    uint128 year;
  }

  /// Lengths of time in seconds, fixed for good. On Polkadot: 30 days, 365 days, 7 days, 30 days.
  struct Times {
    uint40 month;
    uint40 year;
    /// To top up after a payment that failed, and to wait for a page that was ordered.
    uint40 grace;
    uint40 notice;
  }

  struct Site {
    address tenant;
    /// The lease this website belongs to.
    uint32 round;
    bool on;
    bool yearly;
    bool stopped;
    /// The page stood on the name at least once.
    bool live;
    /// The paid period.
    uint40 from;
    uint40 paidUntil;
    /// The fixed part of the price.
    Rates rates;
    /// What was paid for this period.
    uint128 paid;
    /// The storage fee while it waits here.
    uint256 setup;
    /// Empty: the standard card. Else what the server has to show, such as the code of a design.
    string page;
    /// The coin of the next payment, and the coin of the last one.
    address coin;
    address paidIn;
  }

  uint256 public constant MAX_PAGE_BYTES = 512;
  uint128 public constant MAX_RATE = 1e13;

  INameRent public immutable core;
  address public immutable coinA;
  address public immutable coinB;
  uint40 public immutable MONTH;
  uint40 public immutable YEAR;
  uint40 public immutable GRACE;
  uint40 public immutable NOTICE;

  address public publisher;
  bool public paused;
  /// The fixed part of the price, for new websites.
  Rates public rates;
  Rates public storageRates;
  Rates public nextStorageRates;
  uint40 public nextStorageAt;
  string public storageReason;
  /// The storage fee of a new website (0: none).
  uint256 public setupFee;

  mapping(bytes32 => Site) private _sites;
  /// First the coin (0: the coin of the network), then the person.
  mapping(address => mapping(address => uint256)) public owed;
  uint256 private _lock = 1;

  event Ordered(bytes32 indexed node, address indexed tenant, bool yearly, uint128 paid, uint256 setup, address coin);
  event Live(bytes32 indexed node, uint40 paidUntil);
  event Published(bytes32 indexed node, bytes hash);
  event SubPublished(bytes32 indexed node, string sub, bytes hash);
  event PageSet(bytes32 indexed node);
  event Collected(bytes32 indexed node, uint128 amount, uint40 paidUntil, address coin);
  event Missed(bytes32 indexed node, uint40 endsAt);
  event PlanSet(bytes32 indexed node, bool yearly, bool stopped, address coin);
  event Ended(bytes32 indexed node);
  event Refunded(bytes32 indexed node, address indexed tenant, uint256 amount, uint256 setup, address coin);
  event StorageRatesProposed(uint128 month, uint128 year, uint40 from, string reason);
  event SettingsChanged();

  error NotOwner();
  error NotTenant();
  error NotPublisher();
  error NotCore();
  error BadValue();
  error BadCoin();
  error Paused();
  error IsBlocked();
  error SiteOn();
  error SiteOff();
  error NotDue();
  error NotPaid();
  error TooEarly();
  error TooLong();
  error Nothing();
  error Reentered();
  error PriceChanged(uint256 now_);
  error WrongFee(uint256 fee);

  modifier onlyOwner() {
    if (msg.sender != core.owner()) revert NotOwner();
    _;
  }

  modifier locked() {
    if (_lock != 1) revert Reentered();
    _lock = 2;
    _;
    _lock = 1;
  }

  /// @dev The owner and the income account are those of NameRent, also after they change there.
  constructor(address core_, address[2] memory coins_, address publisher_, Times memory t, Rates memory rates_, uint256 setupFee_) {
    if (core_ == address(0) || coins_[0] == address(0) || coins_[1] == address(0)) revert BadValue();
    if (t.month == 0 || t.year < t.month || t.grace == 0 || t.notice == 0) revert BadValue();
    core = INameRent(core_);
    (coinA, coinB) = (coins_[0], coins_[1]);
    publisher = publisher_;
    (MONTH, YEAR, GRACE, NOTICE) = (t.month, t.year, t.grace, t.notice);
    _setRates(rates_);
    setupFee = setupFee_;
  }

  // ---------- reading ----------

  /// @notice Is there a website of the tenant of today on this name?
  function isOn(bytes32 node) public view returns (bool) {
    Site storage s = _sites[node];
    if (!s.on) return false;
    (address tenant, uint32 round, ) = core.tenantOf(node);
    return tenant == s.tenant && round == s.round;
  }

  function siteOf(bytes32 node) public view returns (Site memory s) {
    if (isOn(node)) s = _sites[node];
  }

  function sitesOf(bytes32[] calldata nodes) external view returns (Site[] memory out) {
    out = new Site[](nodes.length);
    for (uint256 i = 0; i < nodes.length; i++) out[i] = siteOf(nodes[i]);
  }

  /// @notice What a period that starts at `at` costs: the fixed part and the storage part of that day.
  function priceAt(Rates memory fix, bool yearly, uint40 at) public view returns (uint128) {
    Rates memory s = nextStorageAt != 0 && at >= nextStorageAt ? nextStorageRates : storageRates;
    return yearly ? fix.year + s.year : fix.month + s.month;
  }

  /// @notice What the next period of this website costs.
  function nextPrice(bytes32 node) external view returns (uint128) {
    Site storage s = _sites[node];
    return priceAt(s.rates, s.yearly, s.paidUntil);
  }

  function isDue(bytes32 node) public view returns (bool) {
    return isOn(node) && block.timestamp >= _sites[node].paidUntil;
  }

  // ---------- the tenant ----------

  function _known(address coin) private view {
    if (coin != coinA && coin != coinB) revert BadCoin();
  }

  /// @notice Order a website: the first period and once the storage fee (msg.value).
  function start(bytes32 node, bool yearly, string calldata page, uint128 maxPrice, address coin) external payable locked {
    _known(coin);
    if (paused) revert Paused();
    (address tenant, uint32 round, bool blocked) = core.tenantOf(node);
    if (tenant != msg.sender) revert NotTenant();
    if (blocked) revert IsBlocked();
    if (isOn(node)) revert SiteOn();
    // An older one of an earlier lease: settle it first.
    _end(node);
    if (msg.value != setupFee) revert WrongFee(setupFee);
    uint40 at = uint40(block.timestamp);
    uint128 price = priceAt(rates, yearly, at);
    if (price > maxPrice) revert PriceChanged(price);
    _sites[node] = Site(tenant, round, true, yearly, false, false, at, at + (yearly ? YEAR : MONTH), rates, price, msg.value, "", coin, coin);
    _setPage(node, page);
    if (!_pull(coin, tenant, address(this), price)) revert NotPaid();
    emit Ordered(node, tenant, yearly, price, msg.value, coin);
  }

  modifier onlyTenant(bytes32 node) {
    if (!isOn(node)) revert SiteOff();
    if (_sites[node].tenant != msg.sender) revert NotTenant();
    _;
  }

  function setPage(bytes32 node, string calldata page) external onlyTenant(node) {
    _setPage(node, page);
  }

  function _setPage(bytes32 node, string calldata page) private {
    if (bytes(page).length > MAX_PAGE_BYTES) revert TooLong();
    _sites[node].page = page;
    emit PageSet(node);
  }

  function setPlan(bytes32 node, bool yearly, bool stopped, address coin) external onlyTenant(node) {
    _known(coin);
    _sites[node].yearly = yearly;
    _sites[node].stopped = stopped;
    _sites[node].coin = coin;
    emit PlanSet(node, yearly, stopped, coin);
  }

  /// @notice An order that is not online yet: everything goes back. The server or the owner can refuse it at once, the
  /// tenant can cancel it when nothing came online within GRACE.
  function cancel(bytes32 node) external locked {
    if (!isOn(node) || _sites[node].live) revert SiteOff();
    if (msg.sender != publisher && msg.sender != core.owner()) {
      if (msg.sender != _sites[node].tenant) revert NotTenant();
      if (block.timestamp < _sites[node].from + GRACE) revert TooEarly();
    }
    _end(node);
  }

  /// @notice Take back what waits here for you, per coin (0: the coin of the network).
  function withdraw(address coin) external locked {
    uint256 n = owed[coin][msg.sender];
    if (n == 0) revert Nothing();
    owed[coin][msg.sender] = 0;
    if (coin == address(0)) {
      (bool ok, ) = msg.sender.call{value: n}("");
      if (!ok) revert NotPaid();
    } else if (!IERC20Web(coin).transfer(msg.sender, n)) revert NotPaid();
  }

  // ---------- the daily job: anybody may run it ----------

  /// @notice Take what is due. Not paid within GRACE, stopped, or never online: the website ends.
  function collect(bytes32 node) external locked {
    if (!isDue(node)) revert NotDue();
    Site storage s = _sites[node];
    // The storage part of the day this period starts, not of the day somebody runs this.
    uint128 price = priceAt(s.rates, s.yearly, s.paidUntil);
    if (!s.live || s.stopped) {
      _off(node);
    } else if (_pull(s.coin, s.tenant, core.feeTo(), price)) {
      s.from = s.paidUntil;
      s.paidUntil += s.yearly ? YEAR : MONTH;
      s.paid = price;
      s.paidIn = s.coin;
      emit Collected(node, price, s.paidUntil, s.coin);
    } else if (block.timestamp >= s.paidUntil + GRACE) {
      _off(node);
    } else {
      emit Missed(node, s.paidUntil + GRACE);
    }
  }

  // ---------- the server ----------

  /// @notice Put the page on the name. The first time the paid period starts, and the money that waited is released.
  function publish(bytes32 node, bytes calldata hash) external locked {
    if (msg.sender != publisher) revert NotPublisher();
    if (!isOn(node)) revert SiteOff();
    if (hash.length == 0) revert BadValue();
    core.setWebsite(node, hash);
    emit Published(node, hash);
    Site storage s = _sites[node];
    if (s.live) return;
    s.live = true;
    s.paidUntil = uint40(block.timestamp) + (s.paidUntil - s.from);
    s.from = uint40(block.timestamp);
    uint256 setup = s.setup;
    address coin = s.paidIn;
    s.setup = 0;
    emit Live(node, s.paidUntil);
    if (s.paid != 0 && !IERC20Web(coin).transfer(core.feeTo(), s.paid)) revert NotPaid();
    if (setup != 0) {
      (bool ok, ) = msg.sender.call{value: setup}("");
      if (!ok) owed[address(0)][msg.sender] += setup;
    }
  }

  /// @notice A subname that shows a page of the website (shop.name.dot), or its end ("").
  function publishSub(bytes32 node, string calldata label, string calldata sub, bytes calldata hash) external locked {
    if (msg.sender != publisher) revert NotPublisher();
    if (!isOn(node)) revert SiteOff();
    core.linkOf(node).setSub(node, label, sub, hash);
    emit SubPublished(node, sub, hash);
  }

  /// @notice The storage fee of a new website. The server keeps it equal to what the network asks.
  function setSetupFee(uint256 amount) external {
    if (msg.sender != publisher && msg.sender != core.owner()) revert NotPublisher();
    setupFee = amount;
    emit SettingsChanged();
  }

  // ---------- NameRent ----------

  /// @notice The lease ended. NameRent itself empties the name.
  function ended(bytes32 node) external {
    if (msg.sender != address(core)) revert NotCore();
    _end(node);
  }

  function _off(bytes32 node) private {
    _end(node);
    core.setWebsite(node, "");
    core.linkOf(node).clearWebSubs(node);
  }

  function _end(bytes32 node) private {
    Site storage s = _sites[node];
    if (!s.on) return;
    if (!s.live) {
      owed[s.paidIn][s.tenant] += s.paid;
      owed[address(0)][s.tenant] += s.setup;
      emit Refunded(node, s.tenant, s.paid, s.setup, s.paidIn);
    }
    delete _sites[node];
    emit Ended(node);
  }

  function _pull(address coin, address from, address to, uint256 amount) private returns (bool) {
    if (amount == 0) return true;
    try IERC20Web(coin).transferFrom(from, to, amount) returns (bool ok) {
      return ok;
    } catch {
      return false;
    }
  }

  // ---------- the owner of NameRent ----------

  function _setRates(Rates memory r) private {
    if (r.month == 0 || r.year == 0 || r.month > MAX_RATE || r.year > MAX_RATE) revert BadValue();
    rates = r;
    emit SettingsChanged();
  }

  /// @notice The fixed part for new websites. Running ones keep theirs.
  function setRates(Rates calldata r) external onlyOwner {
    _setRates(r);
  }

  /// @notice A new storage part for every website, from the first period that starts after NOTICE. `reason` is shown to
  /// the tenants. A second proposal in that time replaces the first and starts the time again.
  function proposeStorageRates(Rates calldata next, string calldata reason) external onlyOwner {
    if (next.month > MAX_RATE || next.year > MAX_RATE || bytes(reason).length == 0) revert BadValue();
    if (bytes(reason).length > MAX_PAGE_BYTES) revert TooLong();
    if (nextStorageAt != 0 && block.timestamp >= nextStorageAt) storageRates = nextStorageRates;
    nextStorageRates = next;
    nextStorageAt = uint40(block.timestamp) + NOTICE;
    storageReason = reason;
    emit StorageRatesProposed(next.month, next.year, nextStorageAt, reason);
  }

  function setPublisher(address next) external onlyOwner {
    publisher = next;
    emit SettingsChanged();
  }

  /// @notice Stops new orders only.
  function setPaused(bool on) external onlyOwner {
    paused = on;
    emit SettingsChanged();
  }

  /// @notice Stop a running website and pay back the time that is left, from the wallet of the owner.
  function stopAndRefund(bytes32 node) external onlyOwner locked {
    if (!isOn(node) || !_sites[node].live) revert SiteOff();
    Site memory s = _sites[node];
    uint256 left = block.timestamp < s.paidUntil ? (uint256(s.paid) * (s.paidUntil - block.timestamp)) / (s.paidUntil - s.from) : 0;
    _off(node);
    if (!_pull(s.paidIn, msg.sender, s.tenant, left)) revert NotPaid();
    emit Refunded(node, s.tenant, left, 0, s.paidIn);
  }
}
