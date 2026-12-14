// Real signed flows on Paseo through the app's own batch builders, market v3 (tiered buyer fee). Public dev accounts only.
import * as M from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/market.ts";
import * as R from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/register.ts";
import { acct, send, pc, USDC, usdcAbi, fmtU, K, nftAbi, tokenIdOf, viem } from "/tmp/dd-signer/lib.mts";
const alice = acct("//Alice"), bob = acct("//Bob"), charlie = acct("//Charlie");
const results: string[] = [];
const rec = (ok: boolean, l: string) => { const x = `${ok ? "PASS" : "FAIL"} ${l}`; results.push(x); console.log(x); };
const bal = async (a: any) => (await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a.h160] })) as bigint;
const owner = async (l: string) => (await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "ownerOf", args: [await tokenIdOf(l)] })) as string;
const textAbi = viem.parseAbi(["function text(bytes32 node, string key) view returns (string)"]);
const note = async (l: string) => { const node = viem.toHex(await tokenIdOf(l), { size: 32 }); return [await pc.readContract({ address: K.contentResolver, abi: textAbi, functionName: "text", args: [node, "sale.price"] }), await pc.readContract({ address: K.contentResolver, abi: textAbi, functionName: "text", args: [node, "sale.payto"] })]; };
const day = () => Math.floor(Date.now() / 1000) + 86400 * 3;
async function step(label: string, who: any, build: () => Promise<any>) {
  const p = await build();
  const r = await send(p.tx, who.signer);
  rec(!!r.ok, `${label} (block ${r.block}) ${r.err ?? ""}`);
  return r.ok;
}
const L = "vrcitest-dwccll";
console.log("market", M.marketOf("paseo").address, "start owner", L, (await owner(L)) === bob.h160 ? "Bob" : await owner(L));
await step("S1 Bob publishes an old-style asking-price note on dwccll", bob, () => R.buildSalePriceBatch("paseo", bob.ss58, L, "3 USDC", bob.ss58));
console.log("     note:", await note(L));
let s = await M.loadMarket("paseo", true);
let b = { a: await bal(alice), b: await bal(bob), c: await bal(charlie) };
await step("E1 Alice offers 1.50 USDC on dwccll (app buildOffer)", alice, () => M.buildOffer("paseo", alice.ss58, s, L, M.parseToken("1.5")!, day()));
const allowA = await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "allowance", args: [alice.h160, M.marketOf("paseo").address] });
rec(allowA === 1_800_000n, `E1b Alice's allowance is price + fee = ${fmtU(allowA)} (expect 1.8)`);
s = await M.loadMarket("paseo", true);
const off = M.inboxOf(s, bob.h160).find((r) => r.label === L)!;
rec(!!off && off.price === 1_500_000n && off.heldPlanck === 100_000_000_000n, `E1c Bob's inbox shows it: ${off && M.formatToken(off.price)}, held ${off?.heldPlanck} planck (10 PAS)`);
await step("E2 Bob accepts (app buildAcceptOffer: clears the note, approves, accepts)", bob, () => M.buildAcceptOffer("paseo", bob.ss58, off));
let a = { a: await bal(alice), b: await bal(bob), c: await bal(charlie) };
const n1 = await note(L);
rec((await owner(L)) === alice.h160 && a.b - b.b === 1_500_000n && a.c - b.c === 300_000n && b.a - a.a === 1_800_000n && n1[0] === "" && n1[1] === "",
  `E2b offer: name→Alice, Bob +${fmtU(a.b - b.b)}, VRCI(Charlie) +${fmtU(a.c - b.c)}, Alice −${fmtU(b.a - a.a)}, old note cleared: ${JSON.stringify(n1)}`);
await step("S2 Alice publishes an asking-price note on dwccll", alice, () => R.buildSalePriceBatch("paseo", alice.ss58, L, "2.5 USDC", alice.ss58));
await step("E3 Alice lists dwccll for 2.50 USDC (app buildListing)", alice, () => M.buildListing("paseo", alice.ss58, L, M.parseToken("2.5")!, day()));
s = await M.loadMarket("paseo", true);
const lst = M.forName(s, L).listing!;
rec(!!lst && M.buyerTotal(lst.price, lst.fee) === 3_000_000n, `E3b listing visible: price ${lst && M.formatToken(lst.price)}, buyer pays ${lst && M.formatToken(M.buyerTotal(lst.price, lst.fee))}`);
b = { a: await bal(alice), b: await bal(bob), c: await bal(charlie) };
await step("E4 Bob buys it (app buildBuy: approve, accept, clear note as new owner)", bob, () => M.buildBuy("paseo", bob.ss58, s, lst));
a = { a: await bal(alice), b: await bal(bob), c: await bal(charlie) };
const n2 = await note(L);
rec((await owner(L)) === bob.h160 && a.a - b.a === 2_500_000n && a.c - b.c === 500_000n && b.b - a.b === 3_000_000n && n2[0] === "" && n2[1] === "",
  `E4b listing: name→Bob, Alice +${fmtU(a.a - b.a)}, VRCI +${fmtU(a.c - b.c)}, Bob −${fmtU(b.b - a.b)}, note cleared: ${JSON.stringify(n2)}`);
s = await M.loadMarket("paseo", true);
await step("E5 Bob lists lzcxxc for 9 USDC (app buildListing)", bob, () => M.buildListing("paseo", bob.ss58, "vrcitest-lzcxxc", M.parseToken("9")!, day()));
s = await M.loadMarket("paseo", true);
const l2 = M.forName(s, "vrcitest-lzcxxc").listing!;
await step("E6 Bob withdraws it (app buildCancel, also clears approval)", bob, () => M.buildCancel("paseo", bob.ss58, s, l2));
const appr = await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "getApproved", args: [await tokenIdOf("vrcitest-lzcxxc")] });
rec(appr === "0x0000000000000000000000000000000000000000", "E6b approval cleared");
let err = ""; try { await M.buildListing("paseo", bob.ss58, "vrcitest-lzcxxc", M.parseToken("0.5")!, day()); } catch (e: any) { err = e.message; }
rec(err.startsWith("The lowest price is 1.00"), `E7 app refuses a price below the contract minimum (1 USDC): "${err}"`);
const allowB = await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "allowance", args: [bob.h160, M.marketOf("paseo").address] });
rec(allowB === 0n, `E8 Bob has no allowance left on the new market (${fmtU(allowB)})`);
// Owner tools: build and dry-run only (not sent)
let ok9 = ""; try { const p = await M.buildSetFee("paseo", alice.ss58, { tiers: [{ upTo: M.MAX_TIER, bps: 1500 }] }); ok9 = p?.tx ? "ok" : "no tx"; } catch (e: any) { ok9 = e.message; }
rec(ok9 === "ok", `E9 owner (Alice) can build a new staffel in one signature (dry run only, not sent): ${ok9}`);
let e10 = ""; try { await M.buildSetFee("paseo", bob.ss58, { tiers: [{ upTo: M.MAX_TIER, bps: 1500 }] }); } catch (e: any) { e10 = e.message; }
rec(!!e10, `E10 a non-owner (Bob) cannot: "${e10.slice(0, 120)}"`);
let ok11 = ""; try { const p = await M.buildSetPaused("paseo", alice.ss58, true); ok11 = p?.tx ? "ok" : "no tx"; } catch (e: any) { ok11 = e.message; }
rec(ok11 === "ok", `E11 owner can build the emergency stop (dry run only, not sent): ${ok11}`);
const cfg = await M.marketConfig("paseo");
rec(cfg.tiers.length === 5 && cfg.minPrice === 1_000_000n && !cfg.paused && M.feeFor(100_000_000_000n, cfg.tiers) === 11_000_000_000n, `E12 app reads the staffel from the contract; local fee for 100k = ${M.formatToken(M.feeFor(100_000_000_000n, cfg.tiers))}`);
(await import("node:fs")).writeFileSync("/tmp/dd-signer/app-e2e3-results.txt", results.join("\n") + "\n");
process.exit(0);
