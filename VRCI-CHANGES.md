# VRCI changes: DotnsMarket

`contracts/vrci/DotnsMarket.sol` is a market for dotNS names (`.dot`) on Polkadot Hub.
It is derived from `contracts/SequenceMarket.sol` (upstream commit `26ed8e0`, Apache-2.0,
audited by Quantstamp in 2023-12 and 2024-07). Upstream files are left untouched.

Status: **test version on Paseo only. Not audited. Do not use with real funds.**

## Why these changes

| # | Upstream behaviour | DotnsMarket | Reason |
|---|---|---|---|
| 1 | UUPS upgradeable proxy (`OwnableUpgradeable`, `UUPSUpgradeable`) | Plain contract (`Ownable`, `ReentrancyGuard`), no upgrade path | Users approve names and USDC to the market. An owner (or a stolen owner key) must not be able to replace the code. A new version means a new contract. |
| 2 | Any ERC-721 / ERC-1155, partial fills | Only the dotNS registrar (immutable), ERC-721, quantity 1 | Smaller attack surface. |
| 3 | Royalty via ERC-2981 or `setRoyaltyInfo` up to 100 %; seller pays on listings, buyer pays on offers | No royalties. One platform fee `feeBps` to `feeRecipient`, set by the owner, hard ceiling `MAX_FEE_BPS = 2500` (25 %) | The dotNS registrar has no ERC-2981 and is upgradeable; a royalty added there would silently change payouts. A ceiling limits owner power. |
| 4 | `additionalFees` chosen by the acceptor; buyer pays on listings, seller pays on offers | Removed | One rule in both directions: **the buyer pays exactly the price; the fee comes out of the price; the seller receives price - fee.** |
| 5 | Fee read at acceptance | Fee rate stored in each request at creation (`Request.feeBps`) | Changing the fee never changes an open listing or offer. |
| 6 | Any currency, native allowed for listings | Owner-managed allow-list of ERC-20 currencies (USDC on deploy); native currency not accepted as payment | Stops offers in worthless look-alike tokens; removes the native-refund logic of upstream. |
| 7 | (none) | **Deposit refund.** The dotNS escrow deposit of a name (10 PAS/DOT, native) moves to the new owner on transfer. The buyer refunds it to the seller in the same transaction. Listing: the buyer sends it as `msg.value` on `acceptRequest`. Offer: the bidder sends it as `msg.value` on `createRequest`; the market holds it and pays it to the seller on acceptance, or back to the bidder on `cancelRequest`. | Otherwise every sale silently moves 10 PAS/DOT of refundable value from seller to buyer. |
| 8 | `recipient` parameter on accept | Removed: the name goes to the buyer, the currency to the seller | Fewer ways to send things to the wrong place. |
| 9 | `_nextRequestId` private | `nextRequestId()` view | Lets the app read all requests without event logs (the Paseo eth-rpc does not index logs of Substrate-signed calls). |
| 10 | `createRequestBatch`, `acceptRequestBatch`, `invalidateRequests(tokenContract)` | Removed | Not needed for one token contract; keeps `msg.value` accounting simple. |

Kept from upstream: `nonReentrant` on every state-changing entry, state deleted before any transfer,
all-or-nothing settlement, only the creator can cancel, `invalidateRequests()`, `isRequestValid(Batch)`,
`getRequest(Batch)`, `_requireInterface`, Uniswap `TransferHelper`.

## `depositOf(tokenId)`

Reads `getReleasePosition(tokenId)` on the dotNS name escrow. Returns the amount when the position
is native, not released, not claimed, and its recipient is the current owner. Returns 0 otherwise
(whitelist or gateway names hold no deposit). Reverts for a non-native deposit asset.
An offer can only be accepted while `depositOf` still equals the deposit held with it.

## Points for the auditor

- Polkadot Hub runs this EVM bytecode in `pallet-revive`. Native value is 18-decimal on the EVM side
  (`NativeToEthRatio = 1e8`); the USDC precompile (asset 1337) is the payment currency.
- Storage deposits (pallet-revive) are charged to the caller that creates storage and refunded to the
  caller that frees it. An accepted offer's storage refund (about 0.15 PAS) goes to the acceptor.
- dotNS protocol 1.1.0 can require a transfer fee (`quoteTransferFee`). The market sends none, so such
  a sale reverts as a whole. The app checks `quoteTransferFee` first.
- `setApprovalForAll` keeps old listings alive if a name comes back; the app only uses per-name `approve`.

## Paseo test deployment

- Market: `0x4e940b0d99b0e077ce3926b7da872813cfd8970d` (Paseo Asset Hub next, block 4338783)
- Constructor: owner = dev account //Alice, registrar `0x4f06e818ba3d987704fd91cf3d868e4b019106ab`,
  name escrow `0x4881afb78e7c908cae818168b926229d93376520`, USDC `0x0000053900000000000000000000000001200000`,
  fee 2000 bps (20 %) to dev account //Charlie (placeholder for the VRCI address).
- Compiler: solc 0.8.19, via-IR, optimizer 200 runs, EVM version paris. 7288 bytes deployed.

## Test results on Paseo (real transactions, public dev accounts)

```
PASS V0 config: owner Alice, fee 20 % to Charlie, max 25 %, USDC allowed, deposit of a name = 10 PAS
PASS V1a owner cannot set the fee above 25 % -> InvalidFee
PASS V1b non-owner cannot set the fee
PASS V1c non-owner cannot allow a currency
PASS V2a buying without refunding the deposit is refused -> InvalidDeposit
PASS V2b buying with too little deposit is refused -> InvalidDeposit
PASS V2 listing sale: name->Bob, 8->Alice, 2 (20 %)->Charlie, Bob paid exactly 10 USDC, 10 PAS deposit->Alice, escrow position now Bob's
PASS V2c the same listing cannot be bought twice
PASS V3a offer without the deposit is refused
PASS V3b owner cannot bid on her own name -> SelfTrade
PASS V3c the market holds exactly the 10 PAS deposit of the open offer
PASS V3d inbox read: the offer shows as valid for the owner
PASS V3e accepting before approving the name is refused
PASS V3 offer accepted: name->Alice, 1.60->Bob, 0.40 (20 %)->Charlie, Alice paid exactly 2, held 10 PAS->Bob, market empty
PASS V4a someone else cannot cancel the offer
PASS V4 cancel returns the 10 PAS deposit, market empty
PASS V4b a cancelled offer cannot be accepted
PASS V5a offer with an expiry in the past -> InvalidExpiry
PASS V5b listing without approval
PASS V5c listing a name you do not own
PASS V5d currency that is not allowed -> InvalidCurrency
PASS V5e offer above your USDC balance/approval -> InvalidCurrencyApproval
PASS V6 listing keeps its 20 % after the fee was lowered to 10 %
PASS V6b fee is 20 % again
PASS V7a before the due date the offer can be accepted
PASS V7b after the due date the offer cannot be accepted -> InvalidExpiry
PASS V7c inbox read marks the expired offer as invalid
PASS V7d cancelling an expired offer returns the 10 PAS deposit
```
