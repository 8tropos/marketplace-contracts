# VRCI changes: DotnsMarket

`contracts/vrci/DotnsMarket.sol` is a market for dotNS names (`.dot`) on Polkadot Hub.
It is derived from `contracts/SequenceMarket.sol` (upstream commit `26ed8e0`, Apache-2.0,
audited by Quantstamp in 2023-12 and 2024-07). Upstream files are left untouched.

Status: **v2, test version on Paseo only. Not audited by an independent human auditor. Do not use with real funds.**
Internal review: `audits/vrci/audit-2-dotnsmarket-v2.md` (written by the builder, so not independent).

## Cost rule (v2)

**The buyer pays every cost; the seller receives exactly the price.** The same rule applies to listings and offers.

| A price of 100 USDC | Buyer pays | Seller receives | Fee recipient receives |
|---|---|---|---|
| USDC | 120 (price + 20 % fee on top) | 100 | 20 |
| Native (PAS/DOT) | 10 (escrow deposit refund) + dotNS transfer fee, if any | 10 (deposit refund) | – |

## Why these changes

| # | Upstream behaviour | DotnsMarket | Reason |
|---|---|---|---|
| 1 | UUPS upgradeable proxy | Plain contract (`Ownable2Step`, `ReentrancyGuard`), no upgrade path | Users approve names and USDC to the market. An owner (or a stolen owner key) must not be able to replace the code. A new version means a new contract. |
| 2 | Any ERC-721 / ERC-1155, partial fills | Only the dotNS registrar (immutable), ERC-721, quantity 1 | Smaller attack surface. |
| 3 | Royalty via ERC-2981 or `setRoyaltyInfo` up to 100 % | No royalties. One service fee `feeBps` to `feeRecipient`, hard ceiling `MAX_FEE_BPS = 2500` (25 %) | The dotNS registrar has no ERC-2981 and is upgradeable; a royalty added there would silently change payouts. A ceiling limits owner power. |
| 4 | `additionalFees` chosen by the acceptor | Removed. **v2: the buyer pays the fee on top of the price, in both directions** (v1 took it out of the price) | One clear rule; the seller always receives the full price. |
| 5 | Fee read at acceptance | Fee rate stored in each request at creation (`Request.feeBps`) | Changing the fee never changes an open listing or offer. |
| 6 | Any currency | Owner-managed allow-list of ERC-20 currencies (USDC on deploy); native currency not accepted as payment | Stops offers in worthless look-alike tokens. |
| 7 | (none) | **Native part paid by the buyer:** the dotNS escrow deposit (moves with the name, refunded to the seller) plus the dotNS transfer fee, if any (`quoteTransferFee`, sent along with the transfer). Listing: buyer sends `nativeDueFor` as `msg.value` on accept. Offer: bidder sends it on create; the market holds it (`Request.held`), pays it out on accept (surplus back to the bidder) or back on cancel. | Otherwise every sale silently moves 10 PAS/DOT of refundable value from seller to buyer, and transfers with a dotNS fee would revert. |
| 8 | `recipient` parameter on accept | Removed: the name goes to the buyer, the currency to the seller | Fewer ways to send things to the wrong place. |
| 9 | `_nextRequestId` private | `nextRequestId()` view | Lets the app read all requests without event logs (the Paseo eth-rpc does not index logs of Substrate-signed calls). |
| 10 | Batch create/accept, `invalidateRequests(tokenContract)` | Removed | Keeps `msg.value` accounting simple. |
| 11 | (v2) | Soulbound names refused (`isSoulbound`, try/catch) | Such names cannot be transferred. |
| 12 | (v2) | `registry.clear(node)` attempted before the transfer (dotNS 2.0+; skipped on 1.1.0) | Hand the name over without the seller's records and subnames. |
| 13 | (v2) | Fee recipient can never be zero or the market; `renounceOwnership` disabled; self-trade refused | A zero recipient would block every open request with a fee; losing the owner would freeze the fee recipient. |

Kept from upstream: `nonReentrant` on every state-changing entry that moves value, state deleted before any
transfer, all-or-nothing settlement, only the creator can cancel, `invalidateRequests()`,
`isRequestValid(Batch)`, `getRequest(Batch)`, `_requireInterface`, Uniswap `TransferHelper`.

## Points for the auditor

- Polkadot Hub runs this EVM bytecode in `pallet-revive`. Native value is 18-decimal on the EVM side
  (1 planck = 1e8 wei); the USDC precompile (asset 1337, 6 decimals) is the payment currency.
- Storage deposits (pallet-revive) are charged to the caller that creates storage and refunded to the
  caller that frees it (about 0.10 PAS to the acceptor).
- Untested on Paseo: transfer fee > 0, soulbound names, `registry.clear` (dotNS 1.1.0 lacks it).
- `_tryClear` can be made to fail by gas limit choice (63/64 rule); see DM2-02 in the review.
- The deposit-follows-the-name assumption is not checked after the transfer; see DM2-03.
- `setApprovalForAll` keeps old listings alive if a name comes back; the app only uses per-name `approve`.

## Paseo test deployments

| Version | Address | Block | Rule |
|---|---|---|---|
| v2 (current) | `0x13ac2824bb22db08abb253226f6ddece4d6aadf2` | 4342314 | buyer pays price + fee + deposit (+ transfer fee) |
| v1 (retired) | `0x4e940b0d99b0e077ce3926b7da872813cfd8970d` | 4338783 | fee out of the price; source kept as `DotnsMarket.v1.sol` |

Constructor v2: owner = dev account //Alice, registrar `0x4f06e818ba3d987704fd91cf3d868e4b019106ab`,
name escrow `0x4881afb78e7c908cae818168b926229d93376520`, registry `0xf34054fd76bbf85f216cf9908226d5f0a72e50ca`,
USDC `0x0000053900000000000000000000000001200000`, fee 2000 bps (20 %) to dev account //Charlie
(placeholder for the VRCI address). Compiler: solc 0.8.19, via-IR, optimizer 200 runs, EVM version paris.
8785 bytes runtime code; deployed code verified equal to this source (only the immutables differ).

## Test results

See `test/vrci/vrci2-results.txt` (42 contract tests) and `test/vrci/app-e2e2-results.txt` (16 app tests). All pass.
