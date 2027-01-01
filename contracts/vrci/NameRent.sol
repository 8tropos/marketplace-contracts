// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.19;

/// @title NameRent
/// @notice Rent a dotNS name per month or per year. The names stay with this service (in NameLink); a tenant decides what
/// a name points to. Rent is taken from the wallet of the tenant, at most once per period and never more than the rent
/// agreed at the start, in the coin the tenant chose: USDC or dotUSD, one for one. Anybody may run the daily job (`collect`, `settle`): it can only do what is due.
/// - Not paid: the name keeps working for the time to top up, then the lease ends. That time starts at the first payment
///   that failed, not before, and a tenant never pays for more than GRACE that passed: a daily job that stood still costs
///   nobody a name or months of rent at once.
/// - dotNS refuses something, or the income account cannot be paid: that never holds up a tenant, a bid or an ending.
/// - A name that came back is in quarantine. In that time people can only bid, never below MIN_BID. A bid is a one-time
///   amount for the right to rent; the rent comes on top. The managers may give such a name its own price.
/// - Others can make an offer on a rented name. Only the tenant can accept it, and receives the full offer.
/// - A name that did not come from a tenant (a short name that dotNS granted to NameLink, or one that was sent to it) is
///   brought in by a manager (`adopt`) and starts with the same bidding.
/// - Website: an extra subscription in a contract of its own (NameWeb), with its own permissions. That contract may
///   set the website of a rented name, nothing else. A blocked name has no website; its rent goes on.
/// - The owner can never take a name from a tenant who pays, nor raise the rent of a running lease.

interface IERC20Rent {
  function transfer(address to, uint256 amount) external returns (bool);
  function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface INameLink {
  function core() external view returns (address);
  function tldNode() external view returns (bytes32);
  function nodeOf(string calldata label) external view returns (bytes32);
  function depositOf(string calldata label) external view returns (uint256);
  function holds(bytes32 node) external view returns (bool);
  function claim(bytes32 node, string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) external returns (bool);
  function register(bytes32 node, string calldata label, bytes32 secret, uint256 maxPrice, uint256 version) external payable;
  function setContenthash(bytes32 node, bytes calldata hash) external;
  function setText(bytes32 node, string calldata key, string calldata value) external;
  function wipe(bytes32 node) external returns (bool);
  function clean(bytes32 node) external view returns (bool);
  function point(bytes32 node, address to) external;
  function move(bytes32 node, address to) external payable;
}

interface INameWeb {
  function core() external view returns (address);
  function isOn(bytes32 node) external view returns (bool);
  function ended(bytes32 node) external;
}

interface IDiscountsRent {
  struct Code {
    bytes32 id;
    uint16 bps;
    uint40 endsAt;
    uint32 maxNames;
    uint32 used;
  }

  function codeOf(bytes32 id) external view returns (Code memory);
  function redeem(bytes32 id, uint32 names, uint16 bps) external;
}

struct FeeTier {
  uint128 upTo;
  uint16 bps;
}

/// @dev The falling scale of the service fee. Code of its own, fixed for good when NameRent is placed: it only keeps NameRent
/// within the size a chain accepts, and works on the scale that NameRent keeps.
library RentFees {
  uint16 public constant MAX_FEE_BPS = 2_500;

  error BadValue();

  function set(FeeTier[] storage tiers, FeeTier[] memory t) external {
    if (t.length == 0 || t.length > 8 || t[0].upTo == 0 || t[t.length - 1].upTo != type(uint128).max) revert BadValue();
    while (tiers.length != 0) tiers.pop();
    for (uint256 i = 0; i < t.length; i++) {
      if (t[i].bps > MAX_FEE_BPS || (i > 0 && (t[i].upTo <= t[i - 1].upTo || t[i].bps > t[i - 1].bps))) revert BadValue();
      tiers.push(t[i]);
    }
  }

  function feeFor(FeeTier[] storage tiers, uint128 amount) external view returns (uint128) {
    uint256 fee;
    uint256 from;
    for (uint256 i = 0; i < tiers.length && amount > from; i++) {
      uint256 to = amount < tiers[i].upTo ? amount : tiers[i].upTo;
      fee += (to - from) * tiers[i].bps;
      from = to;
    }
    return uint128(fee / 10_000);
  }
}

contract NameRent {
  struct Rates {
    uint128 month;
    uint128 year;
  }

  /// Lengths of time in seconds, fixed for good. On Polkadot: 30 days, 365 days, 30 days, 30 days, 7 days, 7 days.
  struct Times {
    uint40 month;
    uint40 year;
    uint40 grace;
    uint40 quarantine;
    /// After a name came back, its price may still change when there already is a bid (that bid is then paid back).
    uint40 review;
    uint40 linkDelay;
  }

  struct Lease {
    address tenant;
    uint40 paidUntil;
    bool yearly;
    /// The tenant stopped the renewal: the lease ends at paidUntil.
    bool stopped;
    bool blocked;
    /// Counts the tenants of this name; an offer belongs to one of them.
    uint32 round;
    Rates rates;
    /// The coin the rent is paid in.
    address coin;
    /// The first payment of this period that failed (0: none). The time to top up counts from here.
    uint40 missedAt;
  }

  struct Freed {
    uint40 at;
    /// End of the bidding: the end of the quarantine, or a little later after a late bid.
    uint40 bidEnds;
    /// Own price for the next tenant; 0: none.
    uint128 minBid;
    Rates rates;
  }

  struct Bid {
    address bidder;
    bool yearly;
    uint128 amount;
    uint128 rent;
    uint256 entry;
    Rates rates;
    address coin;
  }

  struct Offer {
    bytes32 node;
    address bidder;
    uint40 expires;
    uint32 round;
    bool yearly;
    bool open;
    uint128 amount;
    /// Service fee, agreed when the offer was made.
    uint128 fee;
    uint256 entry;
    Rates rates;
    address coin;
    /// The least time the lease must still be paid for when the tenant accepts.
    uint40 minLeft;
  }

  /// A part that can be replaced, after a time in which everybody can see it coming.
  struct Next {
    address at;
    uint40 from;
  }

  struct NameInfo {
    bytes32 node;
    string label;
    Lease lease;
    Freed freed;
    Bid bid;
  }

  /// A bid is never below 24 (both coins have 6 decimals).
  uint128 public constant MIN_BID = 24_000_000;
  uint128 public constant BID_STEP = 1_000_000;
  uint40 private constant LATE_BID = 10 minutes;
  uint16 private constant MAX_BPS = 10_000;

  /// The two coins of the service, fixed for good: USDC and dotUSD. They count one for one.
  address public immutable coinA;
  address public immutable coinB;
  uint40 public immutable MONTH;
  uint40 public immutable YEAR;
  uint40 public immutable GRACE;
  uint40 public immutable QUARANTINE;
  uint40 public immutable REVIEW;
  uint40 public immutable LINK_DELAY;

  address public owner;
  address public pendingOwner;
  address public feeTo;
  mapping(address => bool) public isManager;
  IDiscountsRent public discounts;
  Rates public rates;
  FeeTier[] private _tiers;
  bool public paused;
  /// The service stops for good: tenants may take their name with them.
  bool public closed;

  INameLink public link;
  Next public nextLink;
  /// The website service. A new one is announced like a new link.
  INameWeb public web;
  Next public nextWeb;
  /// Names that still have to move to a new link are at an older one.
  mapping(bytes32 => INameLink) public linkOf;
  /// The website service whose page is on the name (0: none, or the tenant set it).
  mapping(bytes32 => address) public pageBy;

  bytes32[] private _nodes;
  mapping(bytes32 => string) private _label;
  mapping(bytes32 => Lease) private _leases;
  mapping(bytes32 => Freed) private _freed;
  mapping(bytes32 => Bid) private _bids;
  Offer[] private _offers;
  mapping(bytes32 => uint256[]) private _offersOn;

  /// Money that waits for its owner: outbid, offer withdrawn, or a payment that could not be delivered.
  /// First the coin (0: the coin of the network), then the person. Person 0 is the service itself (`payOut`).
  mapping(address => mapping(address => uint256)) public owed;

  uint256 private _lock = 1;

  event Rented(bytes32 indexed node, string label, address indexed tenant, bool yearly, uint128 rent, uint256 entry, uint128 upfront, uint40 paidUntil, address coin);
  event Collected(bytes32 indexed node, address indexed tenant, uint128 amount, uint40 paidUntil, address coin);
  event Missed(bytes32 indexed node, address indexed tenant, uint40 endsAt);
  event PlanSet(bytes32 indexed node, bool yearly, bool stopped, address coin);
  /// reason 1: the tenant stopped, 2: not paid, 3: brought in by a manager, 4: dotNS took the name away (no bidding).
  event CameFree(bytes32 indexed node, string label, address indexed oldTenant, uint8 reason, uint40 quarantineEnds);
  event PriceSet(bytes32 indexed node, uint128 minBid, uint128 month, uint128 year, address by);
  event BidPlaced(bytes32 indexed node, address indexed bidder, uint128 amount, uint40 ends, address coin);
  event BidReturned(bytes32 indexed node, address indexed bidder, uint128 amount, address coin);
  event OfferMade(uint256 indexed id, bytes32 indexed node, address indexed bidder, uint128 amount, uint40 expires, address coin);
  event OfferWithdrawn(uint256 indexed id);
  event OfferAccepted(uint256 indexed id, bytes32 indexed node, address indexed oldTenant, address newTenant, uint128 amount, uint128 fee, address coin);
  event Blocked(bytes32 indexed node, bool blocked);
  event SettingsChanged();
  event ManagerSet(address indexed who, bool on);
  event LinkProposed(address link, uint40 from);
  event LinkChanged(address link);
  event WebProposed(address web, uint40 from);
  event WebChanged(address web);
  event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
  event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

  error NotOwner();
  error NotManager();
  error NotTenant();
  error BadValue();
  error BadCoin();
  error Paused();
  error Taken();
  error NotFree();
  error OnlyBids();
  error BidTooLow(uint256 least);
  error BiddingOver();
  error BiddingOpen();
  error NoBid();
  error HasBid();
  error WrongEntry(uint256 entry);
  error PriceChanged(uint256 now_);
  error NotDue();
  error NotPaid();
  error OfferGone();
  error WebOn();
  error NotWeb();
  error IsBlocked();
  error TooLong();
  error TooEarly();
  error Nothing();
  error NotClosed();
  error Reentered();
  error NotHeld();
  error NotClean();
  error TimeTooShort();

  // The checks are functions of their own: that keeps the contract within the size a chain accepts.
  modifier onlyOwner() {
    _onlyOwner();
    _;
  }

  modifier onlyTenant(bytes32 node) {
    _onlyTenant(node);
    _;
  }

  modifier locked() {
    _enter();
    _;
    _lock = 1;
  }

  function _onlyOwner() private view {
    if (msg.sender != owner) revert NotOwner();
  }

  function _onlyTenant(bytes32 node) private view {
    if (_leases[node].tenant != msg.sender) revert NotTenant();
  }

  function _notBlocked(bytes32 node) private view {
    if (_leases[node].blocked) revert IsBlocked();
  }

  function _enter() private {
    if (_lock != 1) revert Reentered();
    _lock = 2;
  }

  constructor(address owner_, address feeTo_, address[2] memory coins_, Times memory t, Rates memory rates_, FeeTier[] memory tiers_) {
    if (owner_ == address(0) || feeTo_ == address(0) || coins_[0] == address(0) || coins_[1] == address(0) || coins_[0] == coins_[1]) revert BadValue();
    if (t.month == 0 || t.year < t.month || t.grace == 0 || t.quarantine == 0 || t.review == 0 || t.review > t.quarantine || t.linkDelay == 0) revert BadValue();
    owner = owner_;
    feeTo = feeTo_;
    (coinA, coinB) = (coins_[0], coins_[1]);
    (MONTH, YEAR, GRACE, QUARANTINE, REVIEW, LINK_DELAY) = (t.month, t.year, t.grace, t.quarantine, t.review, t.linkDelay);
    _checkRates(rates_);
    rates = rates_;
    RentFees.set(_tiers, tiers_);
    emit OwnershipTransferred(address(0), owner_);
  }

  function _known(address coin) private view {
    if (coin != coinA && coin != coinB) revert BadCoin();
  }

  // ---------- rent a name ----------

  /// @notice Rent a name that nobody has. The tenant pays the dotNS deposit (msg.value) and the first period.
  /// @param code a discount code (0: none), for the first period only
  /// @param maxRent the most the tenant agreed to pay for the first period
  function rentNew(string calldata label, bool yearly, bytes32 secret, uint256 maxPrice, uint256 version, bytes32 code, uint128 maxRent, address coin) external payable locked {
    if (paused || closed) revert Paused();
    INameLink l = link;
    bytes32 node = l.nodeOf(label);
    if (_leases[node].tenant != address(0) || _freed[node].at != 0) revert Taken();
    _add(node, label, l);
    uint256 entry = _entry(node);
    Rates memory r = rates;
    uint128 first = _discounted(_rentOf(r, yearly), code);
    _most(first, maxRent);
    _start(node, msg.sender, yearly, r, first, entry, 0, coin);
    _charge(coin, msg.sender, first);
    // The secret is bound to the tenant: nobody can copy a pending registration and rent the name first. Somebody who
    // sends that registration to dotNS himself only pays the deposit for this tenant, who then gets it back here.
    secret = secretFor(msg.sender, secret);
    if (l.claim(node, label, secret, maxPrice, version)) _give(msg.sender, entry);
    else l.register{value: entry}(node, label, secret, maxPrice, version);
    // What an earlier owner left on the name goes first.
    if (!l.wipe(node)) revert NotClean();
    l.point(node, msg.sender);
  }

  /// The entry amount, which has to come with the call exactly.
  function _entry(bytes32 node) private view returns (uint256 entry) {
    entry = entryOf(node);
    if (msg.value != entry) revert WrongEntry(entry);
  }

  function _rentOf(Rates memory r, bool yearly) private pure returns (uint128) {
    return yearly ? r.year : r.month;
  }

  function _most(uint128 amount, uint128 most) private pure {
    if (amount > most) revert PriceChanged(amount);
  }

  function _add(bytes32 node, string calldata label, INameLink l) private {
    if (bytes(_label[node]).length == 0) {
      _nodes.push(node);
      _label[node] = label;
    }
    linkOf[node] = l;
  }

  /// @notice The secret to use in the dotNS commitment, with the current NameLink as owner of the name.
  function secretFor(address tenant, bytes32 secret) public pure returns (bytes32) {
    return keccak256(abi.encode(tenant, secret));
  }

  /// @notice Rent a name that came back and had no bid in its quarantine: its own price (if any), the entry amount and
  /// the first period.
  function rentAgain(bytes32 node, bool yearly, uint128 maxTotal, address coin) external payable locked {
    if (paused || closed) revert Paused();
    Freed memory f = _freed[node];
    if (f.at == 0) revert NotFree();
    if (block.timestamp < f.at + QUARANTINE) revert OnlyBids();
    if (_bids[node].bidder != address(0)) revert HasBid();
    uint256 entry = _entry(node);
    Rates memory r = ratesOf(node);
    uint128 first = _rentOf(r, yearly);
    uint128 total = first + f.minBid;
    _most(total, maxTotal);
    _start(node, msg.sender, yearly, r, first, entry, f.minBid, coin);
    _charge(coin, msg.sender, total);
    _handOver(node, msg.sender);
    _income(address(0), entry);
  }

  /// A name that came back is only handed over when nothing of the last tenant is left on it.
  function _handOver(bytes32 node, address to) private {
    INameLink l = linkOf[node];
    if (!l.clean(node) && !l.wipe(node)) revert NotClean();
    l.point(node, to);
  }

  function _start(bytes32 node, address tenant, bool yearly, Rates memory r, uint128 first, uint256 entry, uint128 upfront, address coin) private {
    _known(coin);
    _lease(node, tenant, yearly, r, coin);
    uint40 until = uint40(block.timestamp) + _period(yearly);
    _leases[node].paidUntil = until;
    delete _freed[node];
    emit Rented(node, _label[node], tenant, yearly, first, entry, upfront, until, coin);
  }

  function _lease(bytes32 node, address tenant, bool yearly, Rates memory r, address coin) private {
    Lease storage l = _leases[node];
    l.tenant = tenant;
    l.yearly = yearly;
    l.stopped = false;
    l.round += 1;
    l.rates = r;
    l.coin = coin;
    l.missedAt = 0;
  }

  function _period(bool yearly) private view returns (uint40) {
    return yearly ? YEAR : MONTH;
  }

  /// Nobody rents this name from now on; a website goes with it.
  function _noTenant(bytes32 node) private {
    Lease storage l = _leases[node];
    l.tenant = address(0);
    l.paidUntil = 0;
    l.blocked = false;
    _endWeb(node);
  }

  /// @notice Month or year and the coin from the next period on, and whether it renews. Stopping is always possible.
  function setPlan(bytes32 node, bool yearly, bool stopped, address coin) external onlyTenant(node) {
    _known(coin);
    Lease storage l = _leases[node];
    l.yearly = yearly;
    l.stopped = stopped;
    l.coin = coin;
    emit PlanSet(node, yearly, stopped, coin);
  }

  // ---------- the daily job: anybody may run it ----------

  function isDue(bytes32 node) public view returns (bool) {
    Lease storage l = _leases[node];
    return l.tenant != address(0) && block.timestamp >= l.paidUntil;
  }

  /// @notice Take what is due for one name. When nothing can be taken and the time to top up is over, the lease ends.
  /// A name that NameLink no longer holds costs nothing: its lease ends after the same time.
  function collect(bytes32 node) external locked {
    if (!isDue(node)) revert NotDue();
    Lease storage l = _leases[node];
    bool held = linkOf[node].holds(node);
    if (l.stopped) {
      _free(node, 1, held);
      return;
    }
    uint40 at = uint40(block.timestamp);
    if (!held) {
      if (at < l.paidUntil + GRACE) revert NotHeld();
      _free(node, 4, false);
      return;
    }
    uint128 rent = _rentOf(l.rates, l.yearly);
    if (_pull(l.coin, l.tenant, address(this), rent)) {
      uint40 from = l.paidUntil + GRACE < at ? at - GRACE : l.paidUntil;
      l.paidUntil = from + _period(l.yearly);
      l.missedAt = 0;
      emit Collected(node, l.tenant, rent, l.paidUntil, l.coin);
      _income(l.coin, rent);
      return;
    }
    if (l.missedAt == 0) l.missedAt = at;
    if (at >= l.missedAt + GRACE) _free(node, 2, true);
    else emit Missed(node, l.tenant, l.missedAt + GRACE);
  }

  function _free(bytes32 node, uint8 reason, bool held) private {
    address old = _leases[node].tenant;
    _noTenant(node);
    if (held) _toBids(node, old, reason, 0, Rates(0, 0));
    else emit CameFree(node, _label[node], old, 4, 0);
  }

  function _toBids(bytes32 node, address old, uint8 reason, uint128 minBid, Rates memory r) private {
    uint40 ends = uint40(block.timestamp) + QUARANTINE;
    _freed[node] = Freed(uint40(block.timestamp), ends, minBid, r);
    linkOf[node].wipe(node);
    emit CameFree(node, _label[node], old, reason, ends);
  }

  /// @notice Bring in a name that NameLink already holds: one that dotNS granted to it, or that its owner sent to it. It
  /// starts like a name that came back: first only bids, with its own price if there is one.
  /// @dev Whoever sends a name has to empty it first: NameLink does not know which texts and subnames it carried.
  function adopt(string calldata label, uint128 minBid, uint128 month, uint128 year) external locked {
    _onlyManager();
    _checkOwn(minBid, month, year);
    bytes32 node = link.nodeOf(label);
    if (_leases[node].tenant != address(0) || _freed[node].at != 0) revert Taken();
    if (!link.holds(node)) revert NotFree();
    _add(node, label, link);
    _toBids(node, address(0), 3, minBid, Rates(month, year));
  }

  function _onlyManager() private view {
    if (!isManager[msg.sender] && msg.sender != owner) revert NotManager();
  }

  function _checkOwn(uint128 minBid, uint128 month, uint128 year) private pure {
    if ((minBid != 0 && minBid < MIN_BID) || minBid > 1e15 || month > 1e13 || year > 1e13) revert BadValue();
  }

  // ---------- a name that came back: own price and bids ----------

  /// @notice Own price of a name that came back: the least bid (0: none, then MIN_BID counts) and its own rent (0: the
  /// normal rent). After the review time only while there is no bid. A bid that is there already is paid back in full.
  function setPrice(bytes32 node, uint128 minBid, uint128 month, uint128 year) external locked {
    _onlyManager();
    Freed storage f = _freed[node];
    if (f.at == 0) revert NotFree();
    _checkOwn(minBid, month, year);
    if (_bids[node].bidder != address(0)) {
      if (block.timestamp >= f.at + REVIEW) revert HasBid();
      _returnBid(node);
    }
    f.minBid = minBid;
    f.rates = Rates(month, year);
    emit PriceSet(node, minBid, month, year, msg.sender);
  }

  function leastBid(bytes32 node) public view returns (uint128 least) {
    Bid storage b = _bids[node];
    least = _freed[node].minBid;
    if (least < MIN_BID) least = MIN_BID;
    if (b.bidder != address(0)) {
      uint128 step = b.amount / 20;
      least = b.amount + (step > BID_STEP ? step : BID_STEP);
    }
  }

  /// @notice Bid for the right to rent a name in quarantine. The bid, the first period and the entry amount are kept here
  /// until the end, so the winner can always pay; whoever is outbid gets everything back (withdraw).
  /// @param maxRent the most the bidder agreed to pay per period
  function bid(bytes32 node, bool yearly, uint128 amount, uint128 maxRent, address coin) external payable locked {
    _known(coin);
    if (closed) revert Paused();
    Freed storage f = _freed[node];
    if (f.at == 0) revert NotFree();
    if (block.timestamp >= f.bidEnds) revert BiddingOver();
    uint128 least = leastBid(node);
    if (amount < least) revert BidTooLow(least);
    uint256 entry = _entry(node);
    Rates memory r = ratesOf(node);
    uint128 rent = _rentOf(r, yearly);
    _most(rent, maxRent);
    if (_bids[node].bidder != address(0)) _returnBid(node);
    _bids[node] = Bid(msg.sender, yearly, amount, rent, entry, r, coin);
    if (f.bidEnds < block.timestamp + LATE_BID) f.bidEnds = uint40(block.timestamp) + LATE_BID;
    if (!_pull(coin, msg.sender, address(this), uint256(amount) + rent)) revert NotPaid();
    emit BidPlaced(node, msg.sender, amount, f.bidEnds, coin);
  }

  function _returnBid(bytes32 node) private {
    Bid memory b = _bids[node];
    delete _bids[node];
    owed[b.coin][b.bidder] += uint256(b.amount) + b.rent;
    owed[address(0)][b.bidder] += b.entry;
    emit BidReturned(node, b.bidder, b.amount, b.coin);
  }

  /// @notice The bidding is over for REVIEW and the name was still not handed over, for example because dotNS refuses:
  /// the bidder may take everything back.
  function withdrawBid(bytes32 node) external locked {
    if (_bids[node].bidder != msg.sender) revert NoBid();
    if (block.timestamp < _freed[node].bidEnds + REVIEW) revert TooEarly();
    _returnBid(node);
  }

  /// @notice After the bidding the highest bidder becomes the tenant. Anybody may call this.
  function settle(bytes32 node) external locked {
    Bid memory b = _bids[node];
    if (b.bidder == address(0)) revert NoBid();
    if (block.timestamp < _freed[node].bidEnds) revert BiddingOpen();
    delete _bids[node];
    _start(node, b.bidder, b.yearly, b.rates, b.rent, b.entry, b.amount, b.coin);
    _handOver(node, b.bidder);
    _income(b.coin, uint256(b.amount) + b.rent);
    _income(address(0), b.entry);
  }

  // ---------- offers on a rented name ----------

  /// @notice Offer the tenant money to take over the lease. The money stays in the wallet of the bidder until the tenant
  /// accepts; the entry amount is kept here and comes back when the offer is withdrawn.
  /// @param maxFee the most the bidder agreed to pay as service fee
  /// @param maxRent the most the bidder agreed to pay per period
  /// @param minLeft the least time (seconds) the lease must still be paid for when the tenant accepts
  function makeOffer(bytes32 node, uint128 amount, bool yearly, uint40 expires, address coin, uint128 maxFee, uint128 maxRent, uint40 minLeft) external payable locked returns (uint256 id) {
    _known(coin);
    if (closed) revert Paused();
    Lease storage l = _leases[node];
    if (l.tenant == address(0)) revert NotFree();
    if (l.tenant == msg.sender || amount < BID_STEP || expires <= block.timestamp) revert BadValue();
    uint256 entry = _entry(node);
    uint128 fee = feeFor(amount);
    _most(fee, maxFee);
    Rates memory r = ratesOf(node);
    _most(_rentOf(r, yearly), maxRent);
    id = _offers.length;
    _offers.push(Offer(node, msg.sender, expires, l.round, yearly, true, amount, fee, entry, r, coin, minLeft));
    _offersOn[node].push(id);
    emit OfferMade(id, node, msg.sender, amount, expires, coin);
  }

  function withdrawOffer(uint256 id) external locked {
    Offer storage o = _offers[id];
    if (!o.open || o.bidder != msg.sender) revert OfferGone();
    o.open = false;
    emit OfferWithdrawn(id);
    _give(msg.sender, o.entry);
  }

  /// @notice The tenant accepts: receives the full offer; the bidder pays the service fee on top and takes over the lease
  /// with the time that is paid already. Everything the old tenant wrote on the name is removed.
  function acceptOffer(uint256 id) external locked {
    Offer storage o = _offers[id];
    bytes32 node = o.node;
    Lease storage l = _leases[node];
    if (l.tenant != msg.sender) revert NotTenant();
    if (!o.open || o.round != l.round || block.timestamp >= o.expires) revert OfferGone();
    if (block.timestamp >= l.paidUntil) revert NotPaid();
    if (l.paidUntil - block.timestamp < o.minLeft) revert TimeTooShort();
    if (l.blocked) revert IsBlocked();
    o.open = false;
    _lease(node, o.bidder, o.yearly, o.rates, o.coin);
    _endWeb(node);
    if (!_pull(o.coin, o.bidder, msg.sender, o.amount)) revert NotPaid();
    _charge(o.coin, o.bidder, o.fee);
    if (!linkOf[node].wipe(node)) revert NotClean();
    linkOf[node].point(node, o.bidder);
    emit OfferAccepted(id, node, msg.sender, o.bidder, o.amount, o.fee, o.coin);
    _income(address(0), o.entry);
  }

  /// @notice Service fee on an offer: a falling scale, each part of the amount at its own rate.
  function feeFor(uint128 amount) public view returns (uint128) {
    return RentFees.feeFor(_tiers, amount);
  }

  // ---------- what a tenant can set ----------

  function setContenthash(bytes32 node, bytes calldata hash) external onlyTenant(node) locked {
    _notBlocked(node);
    if (address(web) != address(0) && web.isOn(node)) revert WebOn();
    pageBy[node] = address(0);
    linkOf[node].setContenthash(node, hash);
  }

  function setText(bytes32 node, string calldata key, string calldata value) external onlyTenant(node) locked {
    _notBlocked(node);
    linkOf[node].setText(node, key, value);
  }

  /// @notice Where payments to the name go: the wallet of the tenant, unless the tenant chooses another.
  function setAddress(bytes32 node, address to) external onlyTenant(node) locked {
    _notBlocked(node);
    linkOf[node].point(node, to);
  }

  // ---------- the website service ----------

  /// @notice The website service puts its page on a rented name, or takes it off (""). An older service can no longer put
  /// a page, but it can take its own off.
  function setWebsite(bytes32 node, bytes calldata hash) external locked {
    if (hash.length == 0) {
      if (pageBy[node] != msg.sender) revert NotWeb();
      pageBy[node] = address(0);
    } else {
      if (msg.sender != address(web)) revert NotWeb();
      if (_leases[node].tenant == address(0)) revert NotFree();
      _notBlocked(node);
      pageBy[node] = msg.sender;
    }
    linkOf[node].setContenthash(node, hash);
  }

  /// A lease that ends takes its website along, also one of an older service. A fault there never holds up a name: the
  /// website service then closes it itself (`close`).
  function _endWeb(bytes32 node) private {
    address by = pageBy[node];
    if (by != address(0)) pageBy[node] = address(0);
    if (by != address(web)) _tell(by, node);
    _tell(address(web), node);
  }

  function _tell(address service, bytes32 node) private {
    if (service != address(0)) try INameWeb(service).ended(node) {} catch {}
  }

  /// @notice Who rents this name (0: nobody), under which lease, and whether it is blocked.
  function tenantOf(bytes32 node) external view returns (address tenant, uint32 round, bool blocked) {
    Lease storage l = _leases[node];
    return (l.tenant, l.round, l.blocked);
  }

  // ---------- money ----------

  /// @notice Take back what waits here for you, per coin (0: the coin of the network). Apart, so a fault in one coin never
  /// holds up another.
  function withdraw(address coin) external locked {
    uint256 n = owed[coin][msg.sender];
    if (n == 0) revert Nothing();
    owed[coin][msg.sender] = 0;
    if (coin == address(0)) {
      (bool ok, ) = msg.sender.call{value: n}("");
      if (!ok) revert NotPaid();
    } else if (!IERC20Rent(coin).transfer(msg.sender, n)) revert NotPaid();
  }

  /// @notice Income that could not be delivered goes to the income account of today. Anybody may call this.
  function payOut(address coin) external locked {
    uint256 n = owed[coin][address(0)];
    owed[coin][address(0)] = 0;
    _income(coin, n);
  }

  function _pull(address coin, address from, address to, uint256 amount) private returns (bool) {
    if (amount == 0) return true;
    try IERC20Rent(coin).transferFrom(from, to, amount) returns (bool ok) {
      return ok;
    } catch {
      return false;
    }
  }

  function _charge(address coin, address from, uint256 amount) private {
    if (!_pull(coin, from, address(this), amount)) revert NotPaid();
    _income(coin, amount);
  }

  /// Money for the service. It always comes in here first, so an income account that cannot be paid never looks like a
  /// tenant who did not pay.
  function _income(address coin, uint256 amount) private {
    if (amount == 0) return;
    bool sent;
    if (coin == address(0)) (sent, ) = feeTo.call{value: amount}("");
    else try IERC20Rent(coin).transfer(feeTo, amount) returns (bool ok) {
      sent = ok;
    } catch {}
    if (!sent) owed[coin][address(0)] += amount;
  }

  /// A payment that cannot be delivered waits here; it never stops a tenant.
  function _give(address to, uint256 amount) private {
    if (amount == 0) return;
    (bool ok, ) = to.call{value: amount}("");
    if (!ok) owed[address(0)][to] += amount;
  }

  function _discounted(uint128 rent, bytes32 code) private returns (uint128) {
    if (code == bytes32(0) || address(discounts) == address(0)) return rent;
    uint16 bps = discounts.codeOf(code).bps;
    if (bps == 0 || bps > MAX_BPS) return rent;
    discounts.redeem(code, 1, bps);
    return uint128((uint256(rent) * (MAX_BPS - bps)) / MAX_BPS);
  }

  // ---------- reading ----------

  /// @notice The rent of this name for a next tenant: its own rent when it has one, else the normal rent.
  function ratesOf(bytes32 node) public view returns (Rates memory r) {
    r = _leases[node].tenant == address(0) ? _freed[node].rates : _leases[node].rates;
    if (r.month == 0) r.month = rates.month;
    if (r.year == 0) r.year = rates.year;
  }

  /// @notice The entry amount: the dotNS deposit for this name today.
  function entryOf(bytes32 node) public view returns (uint256) {
    return linkOf[node].depositOf(_label[node]);
  }

  function count() external view returns (uint256) {
    return _nodes.length;
  }

  function infoOf(bytes32 node) public view returns (NameInfo memory) {
    return NameInfo(node, _label[node], _leases[node], _freed[node], _bids[node]);
  }

  function list(uint256 from, uint256 size) external view returns (NameInfo[] memory out) {
    uint256 total = _nodes.length;
    uint256 n = from >= total ? 0 : (size < total - from ? size : total - from);
    out = new NameInfo[](n);
    for (uint256 i = 0; i < n; i++) out[i] = infoOf(_nodes[from + i]);
  }

  function offerCount() external view returns (uint256) {
    return _offers.length;
  }

  function offer(uint256 id) external view returns (Offer memory) {
    return _offers[id];
  }

  function offersOn(bytes32 node) external view returns (uint256[] memory) {
    return _offersOn[node];
  }

  function tiers() external view returns (FeeTier[] memory) {
    return _tiers;
  }

  // ---------- owner ----------

  function _checkRates(Rates memory r) private pure {
    if (r.month == 0 || r.year == 0 || r.month > 1e13 || r.year > 1e13) revert BadValue();
  }

  /// @notice Prices for new leases. Running ones keep what was agreed.
  function setRates(Rates calldata rates_) external onlyOwner {
    _checkRates(rates_);
    rates = rates_;
    emit SettingsChanged();
  }

  function setAccounts(address feeTo_, address discounts_) external onlyOwner {
    if (feeTo_ == address(0)) revert BadValue();
    feeTo = feeTo_;
    discounts = IDiscountsRent(discounts_);
    emit SettingsChanged();
  }

  function setManager(address who, bool on) external onlyOwner {
    isManager[who] = on;
    emit ManagerSet(who, on);
  }

  function setTiers(FeeTier[] calldata tiers_) external onlyOwner {
    RentFees.set(_tiers, tiers_);
    emit SettingsChanged();
  }

  /// @notice Stops new rentals only. Paying, stopping, bidding and withdrawing go on.
  function setPaused(bool on) external onlyOwner {
    paused = on;
    emit SettingsChanged();
  }

  /// @notice Abuse: remove what the name points to and stop changes. The website ends and costs nothing more; the lease and
  /// its rent go on until the tenant stops.
  function setBlocked(bytes32 node, bool on) external onlyOwner locked {
    if (_leases[node].tenant == address(0)) revert NotFree();
    _leases[node].blocked = on;
    if (on) {
      _endWeb(node);
      linkOf[node].wipe(node);
    } else linkOf[node].point(node, _leases[node].tenant);
    emit Blocked(node, on);
  }

  /// @notice Take a name out of the service that nobody rents and nobody bid on, after its quarantine. One that dotNS took
  /// away is only forgotten here, so it can come back later.
  function takeOut(bytes32 node, address to) external payable onlyOwner locked {
    Freed memory f = _freed[node];
    if (f.at == 0 || _bids[node].bidder != address(0)) revert NotFree();
    if (block.timestamp < f.at + QUARANTINE) revert TooEarly();
    delete _freed[node];
    if (linkOf[node].holds(node)) linkOf[node].move{value: msg.value}(node, to);
    else _give(msg.sender, msg.value);
  }

  /// @notice The service stops for good. From then on every tenant can take their name.
  function close() external onlyOwner {
    closed = true;
    emit SettingsChanged();
  }

  function takeName(bytes32 node) external payable onlyTenant(node) locked {
    if (!closed) revert NotClosed();
    if (block.timestamp >= _leases[node].paidUntil) revert NotPaid();
    _noTenant(node);
    linkOf[node].move{value: msg.value}(node, msg.sender);
  }

  /// @notice A new NameLink, for example after a dotNS update. Everybody can see it coming for LINK_DELAY.
  /// The first one is set at once: there are no names yet.
  function proposeLink(address next) external onlyOwner {
    if (INameLink(next).core() != address(this)) revert BadValue();
    if (address(link) == address(0)) {
      link = INameLink(next);
      emit LinkChanged(next);
      return;
    }
    if (INameLink(next).tldNode() != link.tldNode()) revert BadValue();
    emit LinkProposed(next, _announce(nextLink, next));
  }

  function applyLink() external onlyOwner {
    link = INameLink(_apply(nextLink));
    emit LinkChanged(address(link));
  }

  /// @notice The website service, in the same way: the first one at once, a next one after LINK_DELAY. The older one then
  /// takes no orders and no money anymore.
  function proposeWeb(address next) external onlyOwner {
    if (INameWeb(next).core() != address(this)) revert BadValue();
    if (address(web) == address(0)) {
      web = INameWeb(next);
      emit WebChanged(next);
      return;
    }
    emit WebProposed(next, _announce(nextWeb, next));
  }

  function applyWeb() external onlyOwner {
    web = INameWeb(_apply(nextWeb));
    emit WebChanged(address(web));
  }

  function _announce(Next storage n, address next) private returns (uint40) {
    (n.at, n.from) = (next, uint40(block.timestamp) + LINK_DELAY);
    return n.from;
  }

  function _apply(Next storage n) private returns (address at) {
    at = n.at;
    if (at == address(0) || block.timestamp < n.from) revert TooEarly();
    n.at = address(0);
  }

  /// @notice Move names to the current link: the owner any name, a tenant only his own. msg.value: transfer fees of dotNS,
  /// the same for each name. What the tenant wrote is removed first and has to be set again.
  function moveNames(bytes32[] calldata nodes) external payable locked {
    if (nodes.length == 0 || msg.value % nodes.length != 0) revert BadValue();
    for (uint256 i = 0; i < nodes.length; i++) {
      bytes32 node = nodes[i];
      address tenant = _leases[node].tenant;
      if (msg.sender != owner && msg.sender != tenant) revert NotTenant();
      INameLink old = linkOf[node];
      if (address(old) == address(0) || old == link) revert BadValue();
      old.wipe(node);
      old.move{value: msg.value / nodes.length}(node, address(link));
      linkOf[node] = link;
      if (!link.holds(node)) revert NotHeld();
      if (tenant != address(0) && !_leases[node].blocked) link.point(node, tenant);
    }
  }

  /// @notice In two steps, so a wrong address changes nothing. Only before the first name it goes at once: whoever
  /// places the contract then hands it over without a second signature.
  function transferOwnership(address next) external onlyOwner {
    if (next == address(0)) revert BadValue();
    if (_nodes.length == 0) {
      emit OwnershipTransferred(owner, next);
      owner = next;
      return;
    }
    pendingOwner = next;
    emit OwnershipTransferStarted(owner, next);
  }

  function acceptOwnership() external {
    if (msg.sender != pendingOwner) revert NotOwner();
    emit OwnershipTransferred(owner, msg.sender);
    owner = msg.sender;
    delete pendingOwner;
  }
}
