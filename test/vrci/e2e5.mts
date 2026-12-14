// Round 5 (build a590fab): real signed flows on Paseo through the app's own builders and their after-checks.
// PUBLIC dev accounts only (//Alice, //Bob). Testnet only. Nothing on Polkadot.
import * as M from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/market.ts";
import * as R from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/register.ts";
import { acct, pc, USDC, usdcAbi, fmtU, K, nftAbi, tokenIdOf, j } from "/tmp/dd-signer/lib.mts";
import { writeFileSync } from "node:fs";
const alice = acct("//Alice"), bob = acct("//Bob"), charlie = acct("//Charlie");
const who = (a: string) => (a?.toLowerCase() === alice.h160.toLowerCase() ? "Alice" : a?.toLowerCase() === bob.h160.toLowerCase() ? "Bob" : a);
const results: string[] = [];
const t0 = Date.now();
const rec = (ok: boolean, l: string) => { const x = `${ok ? "PASS" : "FAIL"} ${l}`; results.push(x); console.log(x); };
const info = (l: string) => { results.push("     " + l); console.log("     " + l); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usdcBal = async (a: any) => (await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a.h160] })) as bigint;
const allowance = async (a: any) => (await pc.readContract({ address: USDC, abi: usdcAbi, functionName: "allowance", args: [a.h160, M.marketOf("paseo").address] })) as bigint;
const owner = async (l: string) => (await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "ownerOf", args: [await tokenIdOf(l)] })) as string;
const approved = async (l: string) => (await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "getApproved", args: [await tokenIdOf(l)] })) as string;
const day = () => Math.floor(Date.now() / 1000) + 86400 * 3;
const row = (p: any, k: string) => (p.review ?? []).find((r: [string, string]) => r[0].startsWith(k))?.[1];

/** Send and wait for finalization, like the app (only a finalized ok counts). */
function sendFinal(tx: any, s: any): Promise<{ ok: boolean; block?: number; err?: string; hash?: string }> {
  return new Promise((res, rej) => {
    const sub = tx.createSubmitAndWatch(s).subscribe({
      next: (ev: any) => {
        if (ev.type === "finalized") { setTimeout(() => sub.unsubscribe(), 0); res({ ok: ev.ok, block: ev.block?.number, err: ev.ok ? undefined : j(ev.dispatchError), hash: ev.txHash }); }
      },
      error: rej,
    });
  });
}
async function step(label: string, w: any, build: () => Promise<any>, opts: { verify?: boolean } = { verify: true }) {
  let p: any;
  try { p = await build(); } catch (e: any) { rec(false, `${label}: could not prepare: ${e.message}`); return null; }
  const r = await sendFinal(p.tx, w.signer);
  rec(!!r.ok, `${label} (final in block ${r.block}) ${r.err ?? ""}`);
  if (r.ok && opts.verify !== false && p.verify) {
    const cs = await p.verify();
    const bad = cs.filter((c: any) => c.ok !== true);
    rec(bad.length === 0, `${label}: app after-checks ${cs.length - bad.length}/${cs.length} ok: ${cs.map((c: any) => `${c.label}${c.ok === true ? "" : c.ok === false ? " ✗" : " ?"}`).join("; ")}`);
  }
  return { p, r };
}

// ---------------- Registration through the app (Alice) ----------------
const label = process.env.LABEL || "vrcitest-" + Array.from({ length: 6 }, () => "abcdefghijkmnpqrstuvwxyz"[Math.floor(Math.random() * 24)]).join("");
info(`New test name: ${label}.paseo`);
const items = await R.prepareItems("paseo", alice.ss58, [label]);
let rs: any;
const sentAt = Number(process.env.SENT_AT || Date.now());
const pend: any = { createdAt: sentAt, commitTx: "0x" + "00".repeat(32), commitSentAt: sentAt };
if (!process.env.LABEL) {
let rs = await R.resumeState("paseo", items, null);
rec(rs.kind === "no-commit", `R1 before step 1 the resume check says "${rs.kind}" (expect no-commit)`);
let thrown = ""; try { R.assertOwnItems(bob.ss58, items); } catch (e: any) { thrown = e.message; }
rec(/Safety stop/.test(thrown), `R2 safety stop when another account would sign: "${thrown.slice(0, 80)}"`);
const commit = await R.buildCommitBatch("paseo", alice.ss58, items);
const c1 = await sendFinal(commit.tx, alice.signer);
rec(!!c1.ok, `R3 step 1 (reserve) final in block ${c1.block}`);
// As if the page was reloaded right after step 1 was sent: the 20 minute window blocks a second step 1.
pend.commitTx = c1.hash;
rec(R.settleUntil(pend, 1) === sentAt + R.SETTLE_MS, `R4 settle window after step 1 runs until ${new Date(sentAt + R.SETTLE_MS).toLocaleTimeString("nl-BE", { timeZone: "Europe/Brussels" })} (Brussel)`);
rs = await R.resumeState("paseo", items, pend);
rec(rs.kind === "wait" || rs.kind === "ready", `R5 after step 1 the resume check says "${rs.kind}" (commitment seen on chain)`);
} else info("continuing after step 1 that was already final (earlier run stopped on a script error)");
for (let i = 0; i < 30; i++) { const cs = await R.commitState("paseo", items); if (cs.ready) break; await sleep(2000); }
rs = await R.resumeState("paseo", items, pend);
rec(rs.kind === "ready", `R6 after the wait: "${rs.kind}" (expect ready)`);
const reg = await R.buildRegisterBatch("paseo", alice.ss58, items);
info(`register: ${reg.calls} calls, value ${reg.value} planck, review ${reg.review ? j(reg.review, 400) : "(shown by the panel)"}`);
const r2 = await sendFinal(reg.tx, alice.signer);
rec(!!r2.ok, `R7 step 2 (register and pay) final in block ${r2.block}`);
const owned = await R.ownedFlags("paseo", items);
rec(owned[0] === "yes" && (await owner(label)) === alice.h160, `R8 fresh owner check: ${owned[0]}, owner ${who(await owner(label))}`);
rs = await R.resumeState("paseo", items, { ...pend, registerTx: r2.hash, registerSentAt: Date.now() });
rec(rs.kind === "done", `R9 resume after step 2 says "${rs.kind}" even inside the settle window (expect done)`);
const other = await R.ownedFlags("paseo", [{ ...items[0], label: "vrcitest-xbxkyx", domain: "vrcitest-xbxkyx.paseo" }]);
rec(other[0] === "no", `R10 a name owned by Bob counts as "${other[0]}" for Alice (expect no)`);

// ---------------- Marketplace ----------------
const cfg = await M.marketConfig("paseo");
info(`market ${M.marketOf("paseo").address}, paused ${cfg.paused}, fee to ${cfg.feeRecipient === charlie.h160 ? "Charlie" : cfg.feeRecipient}`);
// M1 listing with order-id check
const s1 = await step("M1 Alice lists the new name for 1.00 USDC", alice, () => M.buildListing("paseo", alice.ss58, label, M.parseToken("1")!, day()));
let st = await M.loadMarket("paseo", true);
const lst = M.forName(st, label).listing!;
rec(!!lst && who(lst.creator) === "Alice" && lst.price === 1_000_000n, `M1b listing #${lst?.id} visible in the market`);
// M2 offer: split of the locked amount and allowance rows
const s2 = await step("M2 Alice offers 1.20 USDC on Bob's vrcitest-xbxkyx", alice, () => M.buildOffer("paseo", alice.ss58, "vrcitest-xbxkyx", M.parseToken("1.2")!, day()));
if (s2) {
  info(`offer review: ${j(s2.p.review, 900)}`);
  rec(!!row(s2.p, "Locked now · name deposit") && !!row(s2.p, "Locked now · total"), `M2b review splits the locked amount: deposit ${row(s2.p, "Locked now · name deposit")}, transfer fee ${row(s2.p, "Locked now · dotNS transfer fee")}, total ${row(s2.p, "Locked now · total")}`);
}
// M3 buy with allowance rows
const bBob = await usdcBal(bob), bAlice = await usdcBal(alice), bChar = await usdcBal(charlie);
st = await M.loadMarket("paseo", true);
const buy = await step("M3 Bob buys Alice's listing", bob, () => M.buildBuy("paseo", bob.ss58, M.forName(st, label).listing!));
if (buy) {
  info(`buy review: ${j(buy.p.review, 900)}`);
  rec(!!row(buy.p, "Limit left after this") || !!row(buy.p, "Taken now") || !row(buy.p, "Limit set to"), `M3b allowance rows: set ${row(buy.p, "Limit set to") ?? "-"}, taken ${row(buy.p, "Taken now") ?? "-"}, left ${row(buy.p, "Limit left after this") ?? "-"}`);
}
const aBob = await usdcBal(bob), aAlice = await usdcBal(alice), aChar = await usdcBal(charlie);
rec((await owner(label)) === bob.h160 && aAlice - bAlice === 1_000_000n && aChar - bChar === 200_000n && bBob - aBob === 1_200_000n,
  `M3c name→${who(await owner(label))}, Alice +${fmtU(aAlice - bAlice)}, VRCI (Charlie) +${fmtU(aChar - bChar)}, Bob −${fmtU(bBob - aBob)}`);
rec((await allowance(bob)) === 0n, `M3d Bob's limit left after the buy: ${fmtU(await allowance(bob))} (expect 0)`);
// M4 Bob accepts Alice's offer: no primary-name promise
st = await M.loadMarket("paseo", true);
const off = M.inboxOf(st, bob.h160).find((r) => r.label === "vrcitest-xbxkyx" && who(r.creator) === "Alice");
if (off) {
  const acc = await step("M4 Bob accepts Alice's offer on xbxkyx", bob, () => M.buildAcceptOffer("paseo", bob.ss58, off));
  if (acc) rec(/not changed/.test(row(acc.p, "Primary name") ?? ""), `M4b review: Primary name = "${row(acc.p, "Primary name")}"; After the sale = "${row(acc.p, "After the sale")}"`);
  rec((await owner("vrcitest-xbxkyx")) === alice.h160, `M4c xbxkyx now owned by ${who(await owner("vrcitest-xbxkyx"))}`);
} else rec(false, "M4 Alice's offer not found in Bob's inbox");
// M5 two listings for one name: withdrawing one keeps the permission (D)
await step("M5a Bob lists the new name for 5.00 USDC", bob, () => M.buildListing("paseo", bob.ss58, label, M.parseToken("5")!, day()));
const m5b = await step("M5b Bob lists the same name again for 6.00 USDC", bob, () => M.buildListing("paseo", bob.ss58, label, M.parseToken("6")!, day() + 60));
st = await M.loadMarket("paseo", true);
const mine = st.requests.filter((r) => r.isListing && r.label === label && who(r.creator) === "Bob");
info(`Bob's open listings for ${label}: ${mine.map((r) => `#${r.id} ${M.formatToken(r.price)}`).join(", ")}`);
if (mine.length >= 2) {
  const c5 = await step("M5c Bob withdraws the first listing", bob, () => M.buildCancel("paseo", bob.ss58, mine[0]));
  if (c5) rec(/kept/.test(row(c5.p, "Permission") ?? ""), `M5d review: Permission = "${row(c5.p, "Permission")}"`);
  rec(who(await approved(label)) !== "Bob" && (await approved(label)).toLowerCase() === M.marketOf("paseo").address.toLowerCase(), `M5e marketplace permission still set after the first withdrawal`);
  st = await M.loadMarket("paseo", true);
  const last = st.requests.find((r) => r.id === mine[1].id)!;
  const c6 = await step("M5f Bob withdraws the last listing", bob, () => M.buildCancel("paseo", bob.ss58, last));
  if (c6) rec(/no longer/.test(row(c6.p, "Permission") ?? ""), `M5g review: Permission = "${row(c6.p, "Permission")}"`);
  rec((await approved(label)) === "0x0000000000000000000000000000000000000000", `M5h permission removed after the last withdrawal`);
} else if (!m5b) info("M5 the app refuses a second listing for the same name, so D cannot happen through the app");
// M6 offer withdrawal: deposit back and limit lowered
const s6 = await step("M6a Bob offers 1.00 USDC on Alice's vrcitest-xbxkyx", bob, () => M.buildOffer("paseo", bob.ss58, "vrcitest-xbxkyx", M.parseToken("1")!, day()));
st = await M.loadMarket("paseo", true);
const o6 = st.requests.find((r) => !r.isListing && r.label === "vrcitest-xbxkyx" && who(r.creator) === "Bob");
if (s6 && o6) {
  info(`Bob's limit with the open offer: ${fmtU(await allowance(bob))}`);
  const c7 = await step("M6b Bob withdraws his offer", bob, () => M.buildCancel("paseo", bob.ss58, o6));
  if (c7) info(`withdraw review: ${j(c7.p.review, 400)}`);
  rec((await allowance(bob)) === 0n, `M6c Bob's limit after withdrawal: ${fmtU(await allowance(bob))} (expect 0)`);
}
// M7 the after-check notices a mismatch: a listing check run against an order that is gone
if (s1?.p?.verify) {
  const again = await s1.p.verify();
  const f = again.filter((c: any) => c.ok !== true).map((c: any) => c.label);
  rec(f.length > 0, `M7 re-running M1's after-check now that the listing is sold reports: ${f.join("; ") || "nothing"} (expect a failed check)`);
}
info(`duration ${Math.round((Date.now() - t0) / 1000)} s`);
writeFileSync("/tmp/dd-signer/app-e2e5-results.txt", results.join("\n") + "\n");
process.exit(0);
