// App e2e against DotnsMarket v6 on Paseo (app instance 0xb583…90c0, owner Koen, fee to Koen's Fees address).
// Through the app's own builders and after-checks. PUBLIC dev accounts only (//Alice, //Bob). Testnet only.
import * as M from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/market.ts";
import { acct, pc, USDC, usdcAbi, fmtU, K, nftAbi, tokenIdOf, j, api } from "/tmp/dd-signer/lib.mts";
import { writeFileSync } from "node:fs";
const alice = acct("//Alice"), bob = acct("//Bob");
const FEES = "0x39d2e724D3CD75C5034e1894ffd678b97CdfBDF1";
const who = (a: string) => (a?.toLowerCase() === alice.h160.toLowerCase() ? "Alice" : a?.toLowerCase() === bob.h160.toLowerCase() ? "Bob" : a);
const results: string[] = [];
const t0 = Date.now();
const rec = (ok: boolean, l: string) => { const x = `${ok ? "PASS" : "FAIL"} ${l}`; results.push(x); console.log(x); };
const info = (l: string) => { results.push("     " + l); console.log("     " + l); };
const usdcOf = async (a: string) => (await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a] })) as bigint;
const allowance = async (a: any) => (await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "allowance", args: [a.h160, M.marketOf("paseo").address] })) as bigint;
const owner = async (l: string) => (await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "ownerOf", args: [await tokenIdOf(l)] })) as string;
const pas = async (a: any) => (await api.query.System.Account.getValue(a.ss58, { at: "best" })).data.free as bigint;
const day = () => Math.floor(Date.now() / 1000) + 86400 * 3;
const row = (p: any, k: string) => (p.review ?? []).find((r: [string, string]) => r[0].startsWith(k))?.[1];
function sendFinal(tx: any, s: any): Promise<{ ok: boolean; block?: number; err?: string }> {
  return new Promise((res, rej) => {
    const sub = tx.createSubmitAndWatch(s).subscribe({
      next: (ev: any) => { if (ev.type === "finalized") { setTimeout(() => sub.unsubscribe(), 0); res({ ok: ev.ok, block: ev.block?.number, err: ev.ok ? undefined : j(ev.dispatchError) }); } },
      error: rej,
    });
  });
}
async function step(label: string, w: any, build: () => Promise<any>) {
  let p: any;
  try { p = await build(); } catch (e: any) { rec(false, `${label}: could not prepare: ${e.message}`); return null; }
  const r = await sendFinal(p.tx, w.signer);
  rec(!!r.ok, `${label} (final in block ${r.block}) ${r.err ?? ""}`);
  if (r.ok && p.verify) {
    const cs = await p.verify();
    const bad = cs.filter((c: any) => c.ok !== true);
    rec(bad.length === 0, `${label}: app after-checks ${cs.length - bad.length}/${cs.length} ok: ${cs.map((c: any) => `${c.label}${c.ok === true ? "" : c.ok === false ? " ✗" : " ?"}`).join("; ")}`);
  }
  return { p, r };
}
const L = "vrcifee-hssjdv";
info(`market v6 ${M.marketOf("paseo").address}, legacy ${j(M.legacyMarketsOf("paseo"))}, ${L} owned by ${who(await owner(L))}`);

// O: older marketplaces (v5, v4: withdraw only). Both empty at the switch; owner Koen, so Alice may not pause them.
const V5 = "0xd9da4cf1878b0ef72b3c87c7ed000fb93ed36978", V4 = "0x18b7116d0c15c1fffe55469bc163a304f702e044";
const CONTRACTS = "0x3c303e9275B88e1BaD58dE75804772BaB565d00F";
rec(M.marketOf("paseo").address.toLowerCase() === "0xb583321c131421913598eaef195e33a0945c90c0", `O0 the app uses v6: ${M.marketOf("paseo").address}`);
rec(j(M.legacyMarketsOf("paseo")) === j([V5, V4]), `O1 the app treats v5 and v4 as older marketplaces: ${j(M.legacyMarketsOf("paseo"))}`);
for (const s of await M.oldMarketStates("paseo"))
  rec(s.open === 0 && s.owner.toLowerCase() === CONTRACTS.toLowerCase(), `O2 older ${s.address}: ${s.open} open, owner ${s.owner === CONTRACTS ? "Koen (Contracts)" : s.owner}, ${s.paused ? "paused" : "running"}`);
for (const [w, n] of [[alice, "Alice"], [bob, "Bob"]] as const) {
  for (const V of [V5, V4]) {
    const old = (await M.oldRequestsOf("paseo", w.h160)).filter((r: any) => (r.market ?? "").toLowerCase() === V);
    let thrown = ""; try { await M.buildOldCancel("paseo", w.ss58, V); } catch (e: any) { thrown = e.message; }
    rec(old.length === 0 && /Nothing of yours/.test(thrown), `O3 ${n} on ${V.slice(0, 6)}: ${old.length} open; preparing a withdraw says "${thrown}"`);
  }
}
{
  let t1 = ""; try { await M.buildSetOldPaused("paseo", alice.ss58, V5, true); } catch (e: any) { t1 = e.message; }
  rec(/Only the owner/.test(t1), `O4 Alice may not pause v5 (owner Koen): "${t1}"`);
  let t2 = ""; try { await M.buildSetOldPaused("paseo", alice.ss58, M.marketOf("paseo").address, true); } catch (e: any) { t2 = e.message; }
  rec(/not an older marketplace/.test(t2), `O5 the pause builder refuses the current v6: "${t2}"`);
}

// V: v6 listing and offer with the signed maxFee, fee to Koen's Fees address.
const v1 = await step(`V1 Alice lists ${L} for 1.00 USDC on v6`, alice, () => M.buildListing("paseo", alice.ss58, L, M.parseToken("1")!, day(), USDC));
if (v1) info(`listing review: ${j(v1.p.review, 700)}`);
let st = await M.loadMarket("paseo", true);
const lst = M.forName(st, L).listing!;
rec(!!lst && who(lst.creator) === "Alice" && lst.price === 1_000_000n && lst.fee === 200_000n, `V1b listing #${lst?.id} visible, fee ${fmtU(lst?.fee ?? 0n)} (expect 0.2)`);
const MKT = M.marketOf("paseo").address as `0x${string}`;
const froAbi = [{ type: "function", name: "feeRecipientOf", stateMutability: "view", inputs: [{ name: "requestId", type: "uint256" }], outputs: [{ name: "", type: "address" }] }] as const;
const fro = async (id: bigint) => (await pc.readContract({ address: MKT, abi: froAbi, functionName: "feeRecipientOf", args: [id] })) as string;
if (lst) { const fr = await fro(lst.id); rec(fr.toLowerCase() === FEES.toLowerCase(), `N7a listing #${lst.id} remembers fee address ${fr} (expect Koen's Fees)`); }
const bB = await usdcOf(bob.h160), bA = await usdcOf(alice.h160), bF = await usdcOf(FEES);
await step("V2 Bob buys it", bob, () => M.buildBuy("paseo", bob.ss58, lst));
const aB = await usdcOf(bob.h160), aA = await usdcOf(alice.h160), aF = await usdcOf(FEES);
rec((await owner(L)).toLowerCase() === bob.h160.toLowerCase() && aA - bA === 1_000_000n && aF - bF === 200_000n && bB - aB === 1_200_000n,
  `V2b name→${who(await owner(L))}, Alice +${fmtU(aA - bA)}, Fees (Koen) +${fmtU(aF - bF)}, Bob −${fmtU(bB - aB)}`);
const v3 = await step(`V3 Alice offers 1.00 USDC on ${L} (now Bob's)`, alice, () => M.buildOffer("paseo", alice.ss58, L, M.parseToken("1")!, day(), USDC));
if (v3) info(`offer review: ${j(v3.p.review, 700)}`);
st = await M.loadMarket("paseo", true);
const off = M.inboxOf(st, bob.h160).find((r) => r.label === L && who(r.creator) === "Alice");
rec(!!off && off.fee === 200_000n, `V3b offer #${off?.id} in Bob's inbox, fee ${fmtU(off?.fee ?? 0n)}`);
if (off) { const fr = await fro(off.id); rec(fr.toLowerCase() === FEES.toLowerCase(), `N7b offer #${off.id} remembers fee address ${fr}`); }
if (off) {
  const fF = await usdcOf(FEES);
  await step("V4 Bob accepts Alice's offer", bob, () => M.buildAcceptOffer("paseo", bob.ss58, off));
  rec((await owner(L)).toLowerCase() === alice.h160.toLowerCase() && (await usdcOf(FEES)) - fF === 200_000n, `V4b name back with ${who(await owner(L))}, Fees +${fmtU((await usdcOf(FEES)) - fF)}`);
  const fr = await fro(off.id); rec(/^0x0{40}$/i.test(fr), `N7c after acceptance the stored fee address is cleared: ${fr}`);
}
rec((await allowance(bob)) === 0n && (await allowance(alice)) === 0n, `V5 spending limits left: Alice ${fmtU(await allowance(alice))}, Bob ${fmtU(await allowance(bob))} (expect 0)`);
info(`duration ${Math.round((Date.now() - t0) / 1000)} s`);
const sum = `${results.filter((x) => x.startsWith("PASS")).length} PASS, ${results.filter((x) => x.startsWith("FAIL")).length} FAIL`;
console.log(sum);
writeFileSync("/tmp/dd-signer/e2e-v6-result.txt", results.join("\n") + "\n" + sum + "\n");
process.exit(0);
