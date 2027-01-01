# VRCI changes: DotnsMarket

`contracts/vrci/DotnsMarket.sol` is a market for dotNS names (`.dot`) on Polkadot Hub.
It is derived from `contracts/SequenceMarket.sol` (upstream commit `26ed8e0`, Apache-2.0,
audited by Quantstamp in 2023-12 and 2024-07). Upstream files are left untouched.

Status: **v6, test version on Paseo only (see "v6" below). Reviewed by AI models of several companies in December 2026. Not audited by a human auditor. Do not use with real funds.**
Internal review: `audits/vrci/audit-3-dotnsmarket-v3.md`, earlier `audit-2-dotnsmarket-v2.md` (written by the builder, so not independent).

## Cost rule (v3)

**The buyer pays every cost; the seller receives exactly the price.** The same rule applies to listings and offers.

| A price of 100 USDC | Buyer pays | Seller receives | Fee recipient receives |
|---|---|---|---|
| USDC | 120 (price + 20 % fee on top) | 100 | 20 |
| Native (PAS/DOT) | 10 (escrow deposit refund) + dotNS transfer fee, if any | 10 (deposit refund) | – |

**Tiered fee (v3).** The fee is marginal, like income tax brackets: each band of the price pays its own rate,
and a later band never has a higher rate. Owner-settable within hard limits: at most 25 % per band
(`MAX_FEE_BPS`), at most 8 bands (`MAX_FEE_TIERS`), `upTo` strictly rising, the last band open-ended.
The fee amount is computed at creation and stored in the request (`Request.fee`, `uint96`); a schedule
change never touches an open request. Schedule on Paseo (confirmed by VRCI on 13 Dec 2026):

| Part of the price (USDC) | Rate |
|---|---|
| 0 – 10,000 | 20 % |
| 10,000 – 100,000 | 10 % |
| 100,000 – 1,000,000 | 5 % |
| 1,000,000 – 10,000,000 | 2.5 % |
| above 10,000,000 | 1 % |

Effective: 1k → 20 %, 100k → 11 %, 1M → 5.6 %, 10M → 2.81 %, 50M → 1.36 %.

## Why these changes

| # | Upstream behaviour | DotnsMarket | Reason |
|---|---|---|---|
| 1 | UUPS upgradeable proxy | Plain contract (`Ownable2Step`, `ReentrancyGuard`), no upgrade path | Users approve names and USDC to the market. An owner (or a stolen owner key) must not be able to replace the code. A new version means a new contract. |
| 2 | Any ERC-721 / ERC-1155, partial fills | Only the dotNS registrar (immutable), ERC-721, quantity 1 | Smaller attack surface. |
| 3 | Royalty via ERC-2981 or `setRoyaltyInfo` up to 100 % | No royalties. One service fee to `feeRecipient` (v3: tiered schedule), hard ceiling `MAX_FEE_BPS = 2500` (25 %) per band | The dotNS registrar has no ERC-2981 and is upgradeable; a royalty added there would silently change payouts. A ceiling limits owner power. |
| 4 | `additionalFees` chosen by the acceptor | Removed. **v2: the buyer pays the fee on top of the price, in both directions** (v1 took it out of the price) | One clear rule; the seller always receives the full price. |
| 5 | Fee read at acceptance | Fee amount stored in each request at creation (`Request.fee`, v3; v2 stored `feeBps`) | Changing the fee never changes an open listing or offer. |
| 6 | Any currency | Owner-managed allow-list of ERC-20 currencies (USDC on deploy); native currency not accepted as payment | Stops offers in worthless look-alike tokens. |
| 7 | (none) | **Native part paid by the buyer:** the dotNS escrow deposit (moves with the name, refunded to the seller) plus the dotNS transfer fee, if any (`quoteTransferFee`, sent along with the transfer). Listing: buyer sends `nativeDueFor` as `msg.value` on accept. Offer: bidder sends it on create; the market holds it (`Request.held`), pays it out on accept (surplus back to the bidder) or back on cancel. | Otherwise every sale silently moves 10 PAS/DOT of refundable value from seller to buyer, and transfers with a dotNS fee would revert. |
| 8 | `recipient` parameter on accept | Removed: the name goes to the buyer, the currency to the seller | Fewer ways to send things to the wrong place. |
| 9 | `_nextRequestId` private | `nextRequestId()` view | Lets the app read all requests without event logs (the Paseo eth-rpc does not index logs of Substrate-signed calls). |
| 10 | Batch create/accept, `invalidateRequests(tokenContract)` | Removed | Keeps `msg.value` accounting simple. |
| 11 | (v2) | Soulbound names refused (`isSoulbound`, try/catch) | Such names cannot be transferred. |
| 12 | (v2) | `registry.clear(node)` attempted before the transfer (dotNS 2.0+; skipped on 1.1.0) | Hand the name over without the seller's records and subnames. |
| 13 | (v2) | Fee recipient can never be zero or the market; `renounceOwnership` disabled; self-trade refused | A zero recipient would block every open request with a fee; losing the owner would freeze the fee recipient. |
| 14 | (v3) | Tiered service fee `setFeeSchedule(FeeTier[])`, `getFeeSchedule()`, `feeFor(price)` | Lower fee share on expensive names, within hard limits. |
| 15 | (v3) | Post-checks after the transfer: buyer is owner (`TransferNotDone`), escrow position belongs to the buyer and is not released (`DepositNotMoved`) | The buyer never pays a deposit that did not move with the name (DM2-03). |
| 16 | (v3) | `_tryClear` reverts with `InsufficientGas` when `clear` failed and less than 1/32 of the gas is left | A seller can no longer skip the clear by picking a gas limit (DM2-02). |
| 17 | (v3) | `setPaused`: blocks create and accept; cancel always works | Emergency stop, e.g. when dotNS changes its rules. |
| 18 | (v3) | `minPrice` (now 1 USDC, never 0) | Same rule as the app for direct calls (DM2-09). |
| 19 | (v3) | Listings need the per-name approval; `latestListing` makes only the newest listing of a name buyable (`Superseded`) | Old listings can no longer come back (DM2-05). |
| 20 | (v3) | `SafeCast` for stored amounts; `isRequestValid` checks the deposit for listings too; own error `InvalidOwner` | DM2-I4, I6, I7. |
| 21 | (v4) | `RequestParams.maxFee` (`uint96`): the creator signs the highest fee they accept; `createRequest` reverts with `FeeTooHigh(fee, maxFee)` when `feeFor(price)` is higher | The owner could raise the schedule between the moment a user saw the fee and the moment the transaction lands. Now the signed fee is a hard limit. |
| 22 | (v4) | `acceptRequest` reverts with `InvalidCurrency` when the request's currency is no longer allowed; `isRequestValid` returns false for it; `cancelRequest` keeps working | Removing a currency from the allow-list (e.g. a broken or depegged token) must also stop open requests in it, not only new ones. |

Kept from upstream: `nonReentrant` on every state-changing entry that moves value, state deleted before any
transfer, all-or-nothing settlement, only the creator can cancel, `invalidateRequests()`,
`isRequestValid(Batch)`, `getRequest(Batch)`, `_requireInterface`, Uniswap `TransferHelper`.

## Points for the auditor

- Polkadot Hub runs this EVM bytecode in `pallet-revive`. Native value is 18-decimal on the EVM side
  (1 planck = 1e8 wei); the USDC precompile (asset 1337, 6 decimals) is the payment currency.
- Storage deposits (pallet-revive) are charged to the caller that creates storage and refunded to the
  caller that frees it (about 0.10 PAS to the acceptor).
- `clear` on the real dotNS: Paseo now runs dotNS 2.0.1, and a sale there clears the seller's records (`recordsCleared` = true in
  `RequestAccepted`; website link and text record empty after the sale, 27 Dec 2026). Polkadot still runs 1.1.0, which lacks `clear`.
- Untested on the real dotNS: a transfer fee (test accounts pay none) and soulbound names. Tested with mocks (`contracts/vrci/mocks/DotnsMocks.sol`): transfer fee, soulbound, `clear`, gas trick, deposit not moving.
- The gas check in `_tryClear` relies on the 63/64 rule; please confirm it holds in pallet-revive (DM3-05).
- The owner can change the fee schedule (within the limits) and pause; open requests keep their fee, cancel always works (DM3-01, DM3-02).
- (v4) `maxFee` only limits the USDC service fee. The native part (deposit refund + dotNS transfer fee) is not covered
  by it: a listing buyer sends exactly `nativeDueFor` as `msg.value` (wrong value reverts); a bidder's held value is
  checked again at acceptance. Please review whether that is enough, or whether a separate native limit is needed.
- (27 Dec 2026) The owner on Paseo is now a pure proxy (DD-Admin) controlled by a 2-of-3 multisig; the fees go to a second
  pure proxy (DD-Fees). The same setup, with new accounts, is planned for Polkadot.
- **Buyer's address (app side, DM2-01).** The contract itself does not touch name records on dotNS 1.1.0. The app puts the
  record changes in the same `Utility.batch_all` as the sale, so they succeed or fail together:
  buy = `approve` → `acceptRequest` → (`setResolver` to DotnsResolver if the seller chose another resolver) →
  `setAddress(node, buyer)` → optional `claimReverseRecord(label)`; accepting an offer = `setAddress(node, bidder)` →
  `approve` → `acceptRequest`. Names that use the reverse resolver (the default) follow their owner and need no extra call.
  Routing the name through the market was rejected: dotNS `PopRules.transferFloor` would charge the transfer fee twice.
  dotNS 2.0 note: `clear` inside `acceptRequest` would also wipe a record the seller set for the bidder; the name then
  follows its owner (the buyer). Tested: `test/vrci/app-e2e4-results.txt` (incl. rollback proof).

## v4 (13 Dec 2026)

Two changes, both on the request of the AI audits of v3 and the internal review, no change to the cost rule or the fee schedule:

1. **Signed fee limit (`maxFee`).** The app puts the fee it showed in the request. If the owner raised the schedule
   in between, the listing or offer fails and nothing is paid (the app explains this in plain words).
2. **Currency check at acceptance.** A currency taken off the allow-list can no longer be used to settle open
   requests; creators can still cancel (offers get their held native value back).

A new contract means a new address: listings and offers on v3 stay there. The app only offers "withdraw" for v3
(one signature: cancel the requests, remove the name approval for the old market, set the USDC allowance to 0).
11264 bytes runtime code (v3: 11096).

## v5 (15 Dec 2026)

Repair round after the AI audit of v4 (`audit-v4-06182f5-8040c70.md`). No change to the cost rule or the fee schedule.

1. **N5: soulbound check at acceptance.** A name that became soulbound after it was listed (or after an offer was
   made) can no longer be sold: `acceptRequest` reverts with `Soulbound`, the same error as at creation.
2. **N4: strict transfer-fee quote.** `transferFeeOf` only reads "no fee" when `quoteTransferFee` fails without error
   data (function missing on older dotNS). Any failure with error data stops the sale with the new error
   `TransferFeeUnknown(tokenId)`. A quote that runs out of gas also returns empty data on pallet-revive; this stays
   safe because dotNS 1.1.0 checks its own fee (`UnexpectedValue` / `TransferFeeRequired`), so a fee read too low
   can only make the sale fail, never make it cheaper (tests D6/D7).
3. **Listing validity without a quote.** Real dotNS reverts on a quote to `address(0)`, so `isRequestValid` no
   longer quotes for listings; the fee depends on the buyer and is checked at acceptance.

N7 (fee recipient per order): first kept as it was (decision 15 Dec 2026), then built in v6 on the owner's request
the same day.
11319 bytes runtime code. Deployed code of the app instance verified equal to this source (only the immutables
registrar, name escrow and registry differ): `test/vrci/codecheck5.mts`.

| v5 instance | Address | Block |
|---|---|---|
| app (owner VRCI Contracts address, fee to VRCI Fees address) | `0xd9da4cf1878b0ef72b3c87c7ed000fb93ed36978` | 4467346 |
| real dotNS (owner //Alice, fee //Charlie) | `0x3e591e50965a1b9239527504e23cf6af945d8e86` | 4461115 |
| mocks | `0x4756686ca2745cc914190dc1fd92f0900bdbe6df` | 4461115 |

Results: `test/vrci/vrci5-results.txt`, 75 contract tests (incl. part D for N4/N5), all pass;
`test/vrci/app-e2e-v5-results.txt`, 16 app checks against the app instance (listing, buy, offer, accept, fee to the
VRCI Fees address, v4 as the older marketplace), all pass. v4 had no open requests when v5 came.

## v6 (15 Dec 2026)

One change after v5, on the owner's request (15 Dec 2026). No change to the cost rule or the fee schedule.

1. **N7: fee recipient stored per request.** `createRequest` stores the fee recipient of that moment for every
   request with a fee (`_requestFeeRecipient`, readable with `feeRecipientOf(requestId)`). `acceptRequest` pays the
   fee to that stored address; cancel and accept delete it. A new `setFeeRecipient` only applies to new requests, so
   someone who takes over the owner key can no longer redirect the fee of requests that are already open.
   Trade-off: if the VRCI Fees address is lost, open requests keep paying it; the remedy is to withdraw and re-list.
2. **ABI kept compatible.** The `Request` struct, `getRequest` and all events are unchanged; the stored address
   lives in a separate mapping. The app reads the older versions (v5, v4) with the v6 ABI.

11473 bytes runtime code. Deployed code of the app instance verified equal to this source (220 differing bytes,
all in the immutables registrar, name escrow and registry): `test/vrci/codecheck6.mts`.

| v6 instance | Address | Block |
|---|---|---|
| app (owner VRCI Contracts address, fee to VRCI Fees address) | `0xb583321c131421913598eaef195e33a0945c90c0` | 4468234 |
| real dotNS (owner //Alice, fee //Charlie) | `0x180c51e3781f95b89884961d9ed9afbe42d6d0a4` | 4467974 |
| mocks | `0xd050686758be9542996a95feb0601e082d74784d` | 4467974 |

Results: `test/vrci/vrci6-results.txt`, 88 contract tests (A–D as v5, plus part E for N7: the stored address,
a changed fee recipient, cancel and accept clean-up), all pass; `test/vrci/app-e2e-v6-results.txt`, 26 app checks
against the app instance (listing, buy, offer, accept, `feeRecipientOf` = VRCI Fees address and cleared after
acceptance, v5 and v4 as older marketplaces with 0 open requests, the pause builder for older versions), all pass.

App: an owner-only "Older marketplace versions" block in Admin pauses or resumes v5/v4 (`setPaused`), so old
requests cannot be accepted outside the app after a switch. Withdrawing keeps working while paused.

## Paseo test deployments

| Version | Address | Block | Rule |
|---|---|---|---|
| v6 (current, app) | `0xb583321c131421913598eaef195e33a0945c90c0` | 4468234 | as v5, fee recipient stored per request (N7); deployed with VRCI Contracts as owner and VRCI Fees as fee address, since 27 Dec 2026 DD-Admin and DD-Fees (pure proxies of the 2-of-3 multisig) |
| v5 (older, withdraw only) | `0xd9da4cf1878b0ef72b3c87c7ed000fb93ed36978` | 4467346 | as v4, soulbound check at accept, strict transfer-fee quote; owner = VRCI Contracts address, fee to VRCI Fees address |
| v4 (older, withdraw only) | `0x18b7116d0c15c1fffe55469bc163a304f702e044` | 4382814 | as v3, signed `maxFee`, currency check at accept; owner = VRCI Contracts address, fee to VRCI Fees address |
| v4 (test, real dotNS) | `0xd3fe65b6ef766cd146fc2ddbae274365c7d45215` | 4382683 | owner //Alice, fee to //Charlie: contract tests only |
| v4 (test, mocks) | `0x152d49c74fbd149aa93e52078f0330a6a8b51735` | 4382684 | as above, on the v3 test mocks |
| v3 (old, withdraw only) | `0xab0bf1a419c1224395e184e62f13b12895bd02d7` | 4343247 | as v2, tiered fee, post-checks, pause, min price |
| v2 (old) | `0x13ac2824bb22db08abb253226f6ddece4d6aadf2` | 4342314 | buyer pays price + 20 % fee + deposit (+ transfer fee) |
| v1 (retired) | `0x4e940b0d99b0e077ce3926b7da872813cfd8970d` | 4338783 | fee out of the price; source kept as `DotnsMarket.v1.sol` |

Constructor v4 (app): owner = VRCI Contracts address `0x3c303e9275B88e1BaD58dE75804772BaB565d00F`, fee to VRCI Fees
address `0x39d2e724D3CD75C5034e1894ffd678b97CdfBDF1`, the rest as v3 below. The deploy was paid by dev account //Alice.

Constructor v3: owner = dev account //Alice (later moved to the VRCI Contracts address with `Ownable2Step`), registrar `0x4f06e818ba3d987704fd91cf3d868e4b019106ab`,
name escrow `0x4881afb78e7c908cae818168b926229d93376520`, registry `0xf34054fd76bbf85f216cf9908226d5f0a72e50ca`,
USDC `0x0000053900000000000000000000000001200000`, the fee schedule above to dev account //Charlie
(placeholder for the VRCI address), min price 1 USDC. Compiler: solc 0.8.19, via-IR, optimizer 200 runs,
EVM version paris. 11096 bytes runtime code; deployed code verified equal to this source (only the immutables differ).

## Discounts (28 Dec 2026)

`contracts/vrci/Discounts.sol` is a small, separate contract. DotnsMarket v6 does not change and does not know it.

- Wallets: Polkadot public key (32 bytes) and a discount in basis points (0.01% to 100%) on the VRCI registration fee.
- Codes: only a hash, with a discount, an optional last moment and an optional number of names. `redeem` sits in the same
  `batch_all` as the registration and reverts when the code is used up, over, changed or gone.
- Managers: every member of the multisig changes wallets and codes with one signature. Only the owner (DD-Admin) replaces
  the list of managers. Handover of the ownership in two steps.
- No money, no calls to other contracts, no upgrade. The app reads it and lowers its own fee.
- Not seen by the auditors of 27 December 2026.

| Instance on Paseo | Address | Block | Owner | Managers |
|---|---|---|---|---|
| app | `0xf053c6fc63fa07fd06425f4ca9d0345afc1e3b1e` | 5004282 | DD-Admin of VRCI | the three members |
| test | `0x9b90d3dcaa864982a76c4606c5c57a8bb0b54b64` | see results | test DD-Admin | dev accounts //Alice, //Charlie |

Compiled with `test/vrci/compile-discount.cjs` (solc 0.8.19, 5595 bytes runtime code, keccak256
`0xc7d2273cd93e55fa0545ffc33f886a75dcb5eb83e7a8513da44e455aaaf23057`). Tests: `test/vrci/discounts-*-results.txt`;
the script is `scripts/paseo/discount-flow.mts` in the app repository. In the register run one line failed on a timing
mistake of the script; that part was corrected and run again (`discounts-ended-results.txt`).

The first design of that day, `history/DiscountList.sol` (one account keeps the list, no codes), is retired:
`0x94b9cce5c6980f9fa406a782461d6aec1e7e9ccb` (app) and `0xfd89bd349dee5e6dcce3aaf2dff993722984fb88` (test).

## Rental service (30 Dec 2026)

Three contracts, all in `contracts/vrci/`. None can be upgraded. Tests: `test/vrci/rent/` (177 local checks, with time jumps
and misuse) and 83 checks on Paseo with periods of minutes (`results-paseo-2026-12-31.txt`). Not audited.

Test site on Paseo since 31 Dec 2026, owner DD-Admin, a month is a week: `NameRent` `0x76af083ddcadf267bff0b5842f6450ad4940470f`,
`NameLink` `0x85cac9c12e2cadbff0228a98c45f58913ce96e82`, `NameWeb` `0xbddd6a0249bcf04896a0b35c446a5c6b79191ef6`.

| Contract | What it does | Can be replaced |
|---|---|---|
| `NameRent` | Names per month or year, bids in quarantine, offers on rented names, prices, money | no |
| `NameLink` | Holds the names and talks to dotNS | by the owner, after `linkDelay` that everybody can see |
| `NameWeb` | The website subscription, with its own USDC permission | by the owner, after `linkDelay` |

The website was part of `NameRent` first. It moved to a contract of its own because the whole did not fit in the maximum size.

Points for the auditor on `NameWeb`:

- The storage part of the price has no maximum, by decision of the owner of the project. Limits: the fixed part of a running
  website cannot change, a new storage part is announced `NOTICE` in advance with a reason, and counts from the next period.
  The permission of a tenant for USDC has no end date, so the owner key (2-of-3) decides what a period can cost after the
  notice. The app shows the announcement; the tenant can stop before that day.
- The first payment and the storage fee wait in the contract until the first `publish`. The publisher can take only the
  storage fee, and only after that. Never online: `cancel` or `collect` gives both back through `withdraw`.
- `stopAndRefund` pays the time that is left from the wallet of the owner, not from the contract.
- `page` holds a fingerprint of a design, or nothing. What the server makes of it is off chain.
- The publisher key can put another page on a name with a running website. It cannot do that on other names.

## Rental service, second version (1 Jan 2027)

Replaced on the same day by the third version below.

Same three contracts, placed again. Not audited. The version above is replaced; its tenants on Paseo were test accounts.

Test site on Paseo, owner DD-Admin, a month is a week: `NameRent` `0xd8f2a19f8f71a68ff0ab72a2b21e6bf805d70fed`,
`NameLink` `0x32c8987e85750169b5d5930d7d826ba93f8a01af`, `NameWeb` `0x29e3fa84803b7249ee40436ae6fcab7675404450`.

What changed:

- **Two coins.** USDC and dotUSD, fixed in the constructor, one for one, both with 6 decimals. Every lease, bid, offer and
  website remembers its own coin; `setPlan` changes it from the next period on. What is owed is kept per coin.
- **Subnames.** `NameLink.setSub` for the tenant, `NameWeb.publishSub` for pages of the website. NameLink stays owner of each
  subname. Payments to a subname go to the tenant. When the website ends its subnames go; when the lease ends all go.
- **At most 6 subnames.** Taking a name back empties everything in one transaction. Measured on Paseo: 4.8 MB of proof for 12
  texts of 512 bytes and about 0.27 MB per subname, while one transaction may use 8,388,608 bytes. With 10 subnames the
  margin was gone and a name could have become impossible to take back.
- **Names that are brought in.** `adopt`, for managers and the owner, takes in a name that NameLink already holds: granted by
  dotNS, or sent by its owner. It starts like a name that came back, with bids first. This is the route for short names.

Points for the auditor:

- `adopt` trusts that the sender emptied the name. NameLink does not know which texts and subnames it carried.
- On dotNS 1.1.0 (Polkadot) the registry has no `clear`. Can a previous owner keep control over a subname made before the
  name came to NameLink, or before it was registered again?
- One for one is a choice of the project. If one coin loses its value, tenants can pay with it until the contract is replaced.
- `wipe` at its heaviest: 6 subnames, 12 texts of 512 bytes, a website and a refund in the same call. Is the margin enough on
  Polkadot, with other weights?
- `clearWebSubs` and `wipe` loop over storage that a tenant filled. Both are bounded by `MAX_SUBS` and `MAX_KEYS`.

Tests: 227 local checks (`test/vrci/rent/results-local.txt`) and the signed trials on Paseo (`results-paseo-2027-01-01.txt`,
where the last step stopped on 10 subnames, and `results-paseo-2027-01-01-b.txt`, the whole trial again with 6: 133 passed, 0 failed).

## Rental service, third version (1 Jan 2027, after the fourth audit round)

Same three contracts and one library, placed again; the version above is replaced. Not audited in this form. The findings and
the numbers C1 to C8 are those of the comparison of the six audit reports.

- **C1, an older website service stops.** `NameWeb.active()` asks `NameRent` which service counts. An older one takes no
  orders and no money anymore. Ending, cancelling and paying back (`cancel`, `collect`, `close`, `tidy`, `withdraw`) go on.
  `NameRent` remembers per name which service put a page there (`pageBy`), and only that one can take it off.
- **C2, a refusal by dotNS holds up nothing.** Emptying a name is an attempt per part. What dotNS refuses stays on a list
  (`clean`, `wipeAgain`), and the name is not handed to a next tenant before the list is empty (`NotClean`). A bidder can
  always take everything back `REVIEW` after the end of the bidding (`withdrawBid`). A name that NameLink no longer holds
  costs no rent (`NotHeld`).
- **C3, an income account that cannot be paid costs nobody a name.** Money comes into the contract first and is passed on in
  the same call. What cannot be delivered waits under person 0 and goes to the income account of that day (`payOut`).
- **C4, moving names.** After a new NameLink, the owner can move any name, a tenant only the own one. A blocked name gets no
  payment address back.
- **C5, a server that stood still.** The time to top up starts at the first payment that failed on chain (`missedAt`). One
  call never charges for more than `GRACE` that passed.
- **C6, subnames.** Each has an owner: the tenant or the website service. Neither can change one of the other. `takeName`
  empties them before the name is handed over.
- **C7, storage part.** `NameWeb` keeps every part with its start date. A period costs the part of the day it starts, not of
  the day somebody collects it.
- **C8, limits.** `makeOffer` takes a highest fee, a highest rent and the least time that must be left. A stranger who sends
  step 2 of a tenant to dotNS first only pays the deposit: `NameLink.claim` recognises the commitment, and the tenant gets
  the entry amount back. The constructors check their input.
- **Blocked name** (decision of the owner of the project): the website ends and costs nothing more, the lease goes on.
- **A little of each coin from the start.** An account without a coin cannot receive less than the least the coin allows
  (USDC: 0.07 on Paseo, 0.01 on Polkadot). Since C3 the money passes through the contract, so a service fee of 0.05 USDC
  looked like a payment that failed (`NotPaid`); the trial on Paseo found this. After placing, `NameRent` and `NameWeb` each
  get 0.10 of both coins, for good (`scripts/paseo/rent-lib.mts` in the app). The launch check and the alarm watch it.
- **No maximum for the storage part**: decided again on 1 Jan 2027, with the risk of two stolen team keys known.
- **`RentFees`**: a library with the scale of the service fee. It only keeps `NameRent` within 24,576 bytes (now 23,899).
  Its address is part of the code of `NameRent` and cannot change.

Test site on Paseo since 1 Jan 2027, owner DD-Admin, a month is a week: `NameRent` `0x134c4b0b4b69dd505a700cb7588ed6b64badaf94`,
`NameLink` `0x6a3e8472db71d24214e978bf36db3e69ae0aad86`, `NameWeb` `0x162855e5d566615c16bd20a3b919ff6311deed5e`, `RentFees` `0x7b38f764c53c5acd6a448d67f32c320ed0f1a408`.

Points for the auditor:

- `_endWeb` and every call to dotNS while emptying swallow a fault. Can somebody use that, with little gas for example, to
  end a lease and keep a page, a payment address or money where it should not be?
- `claim` trusts a commitment that went through `NameLink.commit`. Is there a way to hold a name there without the right
  deposit, or for another tenant?
- Person 0 in `owed` is the service. Can a payment to a person ever end up there, or the other way round?
- `withdrawBid` after `REVIEW`: can a bidder take the money back and get the name as well?
- `wipe` at its heaviest stays within one transaction; see the measurements below.

Tests: 318 local checks (`results-local.txt`), the signed trial on Paseo in three parts
(`results-paseo-2027-01-01-c.txt`, 174 passed, 0 failed; the first run of part 2 stopped on the finding above) and the same contracts on a local copy of Polkadot with dotNS 1.1.0 and the
periods meant for Polkadot (`results-polkadot-copy-2027-01-01.txt`, 69 passed, 0 failed).

Measured proof size of the heaviest name (6 subnames, 12 texts of 512 bytes), while one transaction may use 8,192 KB:
| | Paseo (limit that was signed, with 20% margin) | Copy of Polkadot |
|---|---|---|
| `acceptOffer`, which empties the name | 7,824 KB | 3,637 KB |
| `collect` with the end of the lease | 876 KB (a light name) | 3,476 KB |
| `rentNew` | 2,886 KB | 1,188 KB |
| `takeName` | not measured | 832 KB |

On Paseo `acceptOffer` therefore comes within 5% of the limit with the margin, and needs about 6,520 KB without it. That is
why `MAX_SUBS` is 6. Storage deposits on the copy of Polkadot: 0.75, 1.06, 0.89 and 0.94 DOT, together 3.64 DOT.

## Test results

v4: `test/vrci/vrci4-results.txt` (62 contract tests: 24 settings, 17 on the real dotNS incl. `maxFee` and the
currency check, 21 with mocks) and `test/vrci/app-e2e-v4-results.txt` (app against the v4 app instance, incl. the
v3 withdraw). All pass.

v3: `test/vrci/vrci3-results.txt` (62 contract tests: 24 settings, 17 on the real dotNS, 21 with mocks) and
`test/vrci/app-e2e3-results.txt` (20 app tests). All pass. v2 results are kept for reference.
App round 4 (buyer's address and primary name in the sale batch): `test/vrci/app-e2e4-results.txt`, 14 checks, all pass.
