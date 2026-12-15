// Contract tests for DotnsMarket v6 (v5 + fee recipient stored per request, N7) on Paseo with the PUBLIC dev accounts //Alice //Bob //Charlie. Paseo only.
// Part A/B: real dotNS market. Part C: same contract on TEST-ONLY mocks (transfer fee, soulbound, clear, gas trick, broken registrar/escrow).
import fs from "node:fs";
import { api, AT, acct, view, rcall, exec, setErrAbi, usdcAbi, nftAbi, USDC, K, viem, tokenIdOf, usdc, fmtU } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci6.json", "utf8")).DotnsMarket;
const mk = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-mocks.json", "utf8"));
const C3 = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci6.json", "utf8"));
const M = C3.market as string, MM = C3.mockMarket as string, MR = C3.mockRegistrar as string, ME = C3.mockEscrow as string, MG = C3.mockRegistry as string;
const abi = art.abi; setErrAbi(abi);
const alice = acct("//Alice"), bob = acct("//Bob"), charlie = acct("//Charlie");
const REG = K.registrar, MAX = (1n << 128n) - 1n, U = 1_000_000n, E18 = 10n ** 18n;
const TIERS = C3.tiers.map((t: any) => ({ upTo: BigInt(t.upTo), bps: t.bps }));
const NOCAP = (1n << 96n) - 1n;
const enc = (fn: string, args: any[] = []) => viem.encodeFunctionData({ abi, functionName: fn, args: fn === "createRequest" ? [{ maxFee: NOCAP, ...args[0] }] : args });
const encX = (a: any, fn: string, args: any[] = []) => viem.encodeFunctionData({ abi: a, functionName: fn, args });
const encN = (fn: string, args: any[]) => encX(nftAbi, fn, args);
const encU = (fn: string, args: any[]) => encX(usdcAbi, fn, args);
const v = (fn: string, args: any[] = [], at = M) => view(abi, at, fn, args);
const nat = async (h: string) => { const l: any = await api.apis.ReviveApi.balance(h, AT); return (l as bigint[]).reduce((s, x, i) => s + (BigInt(x) << (64n * BigInt(i))), 0n); };
const ub = async (h: string) => (await view(usdcAbi, USDC, "balanceOf", [h])) as bigint;
const pas = (w: bigint) => (Number(w) / 1e18).toFixed(4);
const P = (w: bigint) => w / 10n ** 8n; // wei → planck (tx value)
const results: string[] = [];
const rec = (ok: boolean, label: string) => { const l = `${ok ? "PASS" : "FAIL"} ${label}`; results.push(l); console.log(l); };
const save = () => fs.writeFileSync(`/tmp/dd-signer/vrci6-results-${part}.txt`, results.join("\n") + "\n");
async function refused(from: any, dest: string, data: `0x${string}`, label: string, value = 0n, expect?: string) {
  const r = await rcall(from, dest, data, value);
  rec(!r.ok && (!expect || r.why.includes(expect)), `${label} → ${r.ok ? "WOULD SUCCEED" : r.why}`);
}
async function create(from: any, at: string, p: any, value: bigint, label: string) {
  const id = (await v("nextRequestId", [], at)) as bigint;
  await exec(from, at, enc("createRequest", [p]), `${label} (request #${id})`, value);
  return id;
}
const now = () => BigInt(Math.floor(Date.now() / 1000));
const exp = () => now() + 86400n;
const valid = async (id: bigint, at = M) => ((await v("isRequestValid", [id], at)) as any)[0] as boolean;
const req = async (id: bigint, at = M) => (await v("getRequest", [id], at)) as any;
const localFee = (price: bigint, tiers = TIERS) => { let s = 0n, lo = 0n; for (const t of tiers) { if (price <= lo) break; const up = price < t.upTo ? price : t.upTo; s += (up - lo) * BigInt(t.bps); lo = t.upTo; } return s / 10000n; };
const posAbi = viem.parseAbi(["struct P { address recipient; address asset; uint256 amount; uint64 withdrawAvailableAt; bool released; bool claimed; uint64 redeemableUntil; }", "function getReleasePosition(uint256 tokenId) view returns (P position)"]);
const TX = 10n ** 17n;
async function invariant(at: string, label: string) {
  const next = (await v("nextRequestId", [], at)) as bigint; let held = 0n;
  for (let i = 0n; i < next; i++) held += BigInt((await req(i, at)).held);
  const bal = await nat(at); rec(bal === held, `${label}: market native ${pas(bal)} PAS == sum of held ${pas(held)} PAS (${next} requests)`);
}
const part = process.argv[2] ?? "all";

if (part === "all" || part === "A") {
  console.log("\n== A. Fee schedule (views + owner checks), real market", M);
  const sched = (await v("getFeeSchedule")) as any[];
  rec(sched.length === 5 && sched.every((t, i) => BigInt(t.upTo) === TIERS[i].upTo && Number(t.bps) === TIERS[i].bps), "A1 getFeeSchedule returns the 5 deployed tiers (20/10/5/2.5/1%)");
  const pts: [bigint, bigint][] = [[1n, 0n], [U, 200_000n], [1000n * U, 200n * U], [10_000n * U, 2000n * U], [10_000n * U + 1n, 2000n * U], [100_000n * U, 11_000n * U], [1_000_000n * U, 56_000n * U], [10_000_000n * U, 281_000n * U], [50_000_000n * U, 681_000n * U], [MAX, localFee(MAX)]];
  for (const [p, want] of pts) { const got = (await v("feeFor", [p])) as bigint; rec(got === want && got === localFee(p), `A2 feeFor(${fmtU(p)} USDC) = ${fmtU(got)} (expected ${fmtU(want)}, ${p > 0n ? (Number(got * 10000n / p) / 100).toFixed(2) : 0}% effective)`); }
  const T = (xs: [bigint, number][]) => xs.map(([upTo, bps]) => ({ upTo, bps }));
  const bad: [string, any[]][] = [["empty schedule", []], ["9 tiers", T([...Array(8)].map((_, i) => [BigInt(i + 1) * U, 100] as [bigint, number]).concat([[MAX, 100]]))], ["last tier not open-ended", T([[10_000n * U, 2000]])],
    ["rate goes up", T([[10_000n * U, 1000], [MAX, 2000]])], ["upTo not rising", T([[10_000n * U, 2000], [10_000n * U, 1000], [MAX, 500]])], ["rate above 25%", T([[MAX, 2600]])], ["upTo zero", T([[0n, 2000], [MAX, 1000]])]];
  for (const [l, s] of bad) await refused(alice, M, enc("setFeeSchedule", [s]), `A3 setFeeSchedule refused: ${l}`, 0n, "InvalidFee");
  const okDry = await rcall(alice, M, enc("setFeeSchedule", [T([[MAX, 2500]])])); rec(okDry.ok, "A4 a flat 25% schedule is accepted (dry run, the maximum)");
  await refused(bob, M, enc("setFeeSchedule", [TIERS]), "A5 non-owner cannot change the schedule", 0n, "Ownable");
  await refused(alice, M, enc("setMinPrice", [0n]), "A6 setMinPrice(0) refused", 0n, "InvalidPrice");
  await refused(bob, M, enc("setPaused", [true]), "A7 non-owner cannot pause", 0n, "Ownable");
  await refused(alice, M, enc("renounceOwnership", []), "A8 renounceOwnership disabled", 0n, "RenounceDisabled");
  await refused(alice, M, enc("setFeeRecipient", ["0x0000000000000000000000000000000000000000"]), "A9 fee recipient 0 refused");
  save();
}

if (part === "all" || part === "B") {
  console.log("\n== B. Real dotNS flows (v5)");
  const X = await tokenIdOf("vrcifee-hssjdv"), Y = await tokenIdOf("vrcifee-inekvb");
  rec((await view(nftAbi, REG, "ownerOf", [X])) === alice.h160 && (await view(nftAbi, REG, "ownerOf", [Y])) === alice.h160, "B0 Alice owns vrcifee-hssjdv and vrcifee-inekvb");
  const D = (await v("depositOf", [X])) as bigint, DY = (await v("depositOf", [Y])) as bigint; console.log("  deposit", pas(D), "/", pas(DY), "PAS");
  await refused(alice, M, enc("createRequest", [{ isListing: true, tokenId: X, expiry: exp(), currency: USDC, price: U - 1n, maxFee: NOCAP }]), "B1 price below minPrice refused", 0n, "InvalidPrice");
  await exec(alice, REG, encN("approve", [M, X]), "Alice approves the market for vrcifee-hssjdv");
  // v4: maxFee
  await refused(alice, M, enc("createRequest", [{ isListing: true, tokenId: X, expiry: exp(), currency: USDC, price: 2n * U, maxFee: 399_999n }]), "B2 listing at 2 USDC with maxFee 0.399999 (fee is 0.40) refused", 0n, "FeeTooHigh");
  const L1 = await create(alice, M, { isListing: true, tokenId: X, expiry: exp(), currency: USDC, price: 2n * U, maxFee: 400_000n }, 0n, "Alice lists vrcifee-hssjdv for 2 USDC, maxFee exactly 0.40");
  rec(BigInt((await req(L1)).fee) === 400_000n && (await valid(L1)), "B3 listing stored with fee 0.40 and valid");
  // Owner raises the schedule just before a bid lands: the bid fails instead of costing more.
  await exec(alice, USDC, encU("approve", [M, 4n * U]), "Alice approves 4 USDC");
  await exec(alice, M, enc("setFeeSchedule", [[{ upTo: MAX, bps: 2500 }]]), "Owner raises the schedule to a flat 25%");
  await refused(bob, M, enc("createRequest", [{ isListing: false, tokenId: Y, expiry: exp(), currency: USDC, price: 2n * U, maxFee: 400_000n }]), "B4 bid signed for fee 0.40 refused after the owner raised it to 0.50", P(DY), "FeeTooHigh");
  rec(BigInt((await req(L1)).fee) === 400_000n, "B5 the open listing keeps its fee 0.40");
  await exec(alice, M, enc("setFeeSchedule", [TIERS]), "Owner restores the tiered schedule");
  // v4: currency removed -> no acceptance, cancel still works
  await exec(bob, USDC, encU("approve", [M, 2_400_000n]), "Bob approves 2.4 USDC");
  await exec(alice, M, enc("setCurrencyAllowed", [USDC, false]), "Owner stops USDC");
  rec(!(await valid(L1)), "B6 listing in a stopped currency shows as not valid");
  await refused(bob, M, enc("acceptRequest", [L1]), "B7 buying it refused", P(D), "InvalidCurrency");
  await refused(alice, M, enc("createRequest", [{ isListing: true, tokenId: Y, expiry: exp(), currency: USDC, price: U, maxFee: NOCAP }]), "B8 new request in it refused", 0n, "InvalidCurrency");
  await exec(alice, M, enc("setCurrencyAllowed", [USDC, true]), "Owner allows USDC again");
  rec(await valid(L1), "B9 listing valid again");
  // Listing sale
  await refused(bob, M, enc("acceptRequest", [L1]), "B10 buying with the wrong native value refused", P(D) - 1n, "InvalidDeposit");
  let b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160), mN: await nat(M) };
  await exec(bob, M, enc("acceptRequest", [L1]), "Bob buys vrcifee-hssjdv (2.4 USDC + deposit)", P(D));
  let a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160), mN: await nat(M) };
  const px: any = await view(posAbi, K.nameEscrow, "getReleasePosition", [X]);
  rec((await view(nftAbi, REG, "ownerOf", [X])) === bob.h160 && px.recipient === bob.h160 && a.aU - b.aU === 2n * U && a.cU - b.cU === 400_000n && b.bU - a.bU === 2_400_000n && a.aN - b.aN === D && a.mN === b.mN && b.bN - a.bN > D - 2n * TX && b.bN - a.bN < D + 2n * TX,
    "B11 listing sale: seller +2 USDC and exactly the deposit, fee 0.40 to recipient, buyer -2.4 USDC, deposit position now Bob's, market keeps nothing");
  // Offer sale with a signed maxFee
  await exec(alice, USDC, encU("approve", [M, 3_600_000n]), "Alice approves 3.6 USDC");
  const O2 = await create(alice, M, { isListing: false, tokenId: X, expiry: exp(), currency: USDC, price: 3n * U, maxFee: 600_000n }, P(D), "Alice bids 3 USDC on vrcifee-hssjdv, maxFee 0.60");
  const r2 = await req(O2); rec(BigInt(r2.fee) === 600_000n && BigInt(r2.held) === D && (await valid(O2)), "B12 offer stores fee 0.60 and holds the deposit");
  await exec(bob, REG, encN("approve", [M, X]), "Bob approves the market for vrcifee-hssjdv");
  b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160), mN: await nat(M) };
  await exec(bob, M, enc("acceptRequest", [O2]), "Bob accepts the offer");
  a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160), mN: await nat(M) };
  const pz: any = await view(posAbi, K.nameEscrow, "getReleasePosition", [X]);
  rec((await view(nftAbi, REG, "ownerOf", [X])) === alice.h160 && pz.recipient === alice.h160 && a.bU - b.bU === 3n * U && a.cU - b.cU === 600_000n && b.aU - a.aU === 3_600_000n && b.mN - a.mN === D && a.bN - b.bN > D - 2n * TX && a.bN - b.bN < D + 2n * TX,
    "B13 offer sale: seller +3 USDC and ~the deposit, fee 0.60, bidder -3.6 USDC, deposit position back to Alice, market empty");
  // Offer cancelled while its currency is stopped: held value comes back
  await exec(alice, REG, encN("approve", [M, Y]), "Alice approves the market for vrcifee-inekvb");
  await exec(bob, USDC, encU("approve", [M, 1_200_000n]), "Bob approves 1.2 USDC");
  const O3 = await create(bob, M, { isListing: false, tokenId: Y, expiry: exp(), currency: USDC, price: U, maxFee: 200_000n }, P(DY), "Bob bids 1 USDC on vrcifee-inekvb (holds the deposit)");
  await exec(alice, M, enc("setCurrencyAllowed", [USDC, false]), "Owner stops USDC");
  await refused(alice, M, enc("acceptRequest", [O3]), "B14 accepting an offer in a stopped currency refused", 0n, "InvalidCurrency");
  const m0 = await nat(M);
  await exec(bob, M, enc("cancelRequest", [O3]), "Bob cancels his offer while USDC is stopped");
  rec(m0 - (await nat(M)) === DY, "B15 cancel works; the held deposit left the market back to Bob");
  await exec(alice, M, enc("setCurrencyAllowed", [USDC, true]), "Owner allows USDC again");
  await exec(alice, REG, encN("approve", ["0x0000000000000000000000000000000000000000", Y]), "Alice removes the market approval (clean-up)");
  await invariant(M, "B16 invariant real market");
  save();
}

if (part === "all" || part === "C") {
  console.log("\n== C. Mock dotNS (TEST ONLY), market", MM);
  const eA = mk.MockEscrow.abi, rA = mk.MockRegistrar.abi, gA = mk.MockRegistry.abi;
  const base = BigInt(Date.now()) * 100n, id1 = base + 1n, id2 = base + 2n, id3 = base + 3n;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const vr = (a: any, at: string, fn: string, args: any[]) => view(a, at, fn, args);
  const cleared = async (id: bigint) => (await vr(gA, MG, "clearedCount", [viem.pad(viem.toHex(id), { size: 32 })])) as bigint;
  await exec(alice, USDC, encU("approve", [MM, 10n * U]), "Alice approves 10 USDC to the mock market");
  await exec(bob, USDC, encU("approve", [MM, 5n * U]), "Bob approves 5 USDC to the mock market");
  await exec(alice, MG, encX(gA, "setMode", [0n, 3000n]), "Registry: no clear function (like dotNS today)");
  // C1 listing with dotNS transfer fee
  await exec(alice, MR, encX(rA, "mint", [alice.h160, id1]), "mint mock name 1 to Alice");
  await exec(alice, ME, encX(eA, "setPosition", [id1, alice.h160, ZERO, E18]), "name 1 holds a 1 PAS deposit for Alice");
  await exec(alice, MR, encX(rA, "setFee", [id1, E18 / 2n]), "name 1 transfer fee 0.5 PAS");
  await exec(alice, MR, encX(rA, "approve", [MM, id1]), "Alice approves the market for name 1");
  const L = await create(alice, MM, { isListing: true, tokenId: id1, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 1 for 1 USDC");
  rec((await v("nativeDueFor", [id1, bob.h160], MM)) === 3n * E18 / 2n, "C1 nativeDueFor = 1 PAS deposit + 0.5 PAS transfer fee");
  await refused(bob, MM, enc("acceptRequest", [L]), "C2 paying only the deposit (no transfer fee) refused", P(E18), "InvalidDeposit");
  let b: any = { a: await nat(alice.h160), r: await nat(MR), m: await nat(MM), aU: await ub(alice.h160), cU: await ub(charlie.h160) };
  await exec(bob, MM, enc("acceptRequest", [L]), "Bob buys name 1 (1.2 USDC + 1.5 PAS)", P(3n * E18 / 2n));
  let a: any = { a: await nat(alice.h160), r: await nat(MR), m: await nat(MM), aU: await ub(alice.h160), cU: await ub(charlie.h160) };
  const p1: any = await vr(eA, ME, "getReleasePosition", [id1]);
  rec((await vr(rA, MR, "ownerOf", [id1])) === bob.h160 && p1.recipient === bob.h160 && a.a - b.a === E18 && a.r - b.r === E18 / 2n && a.m === b.m && a.aU - b.aU === U && a.cU - b.cU === 200_000n && (await cleared(id1)) === 0n,
    "C3 listing sale with transfer fee: seller +1 PAS exactly, registrar +0.5 PAS, +1 USDC, fee 0.20, no clear (records stay, as on dotNS today)");
  // C2 offer, transfer fee rises then falls; registry with clear
  await exec(alice, MR, encX(rA, "mint", [bob.h160, id2]), "mint mock name 2 to Bob");
  await exec(alice, ME, encX(eA, "setPosition", [id2, bob.h160, ZERO, E18]), "name 2 holds a 1 PAS deposit for Bob");
  await exec(alice, MR, encX(rA, "setFee", [id2, E18 / 2n]), "name 2 transfer fee 0.5 PAS");
  await refused(alice, MM, enc("createRequest", [{ isListing: false, tokenId: id2, expiry: exp(), currency: USDC, price: U }]), "C4 offer without the transfer fee in value refused", P(E18), "InvalidDeposit");
  const O = await create(alice, MM, { isListing: false, tokenId: id2, expiry: exp(), currency: USDC, price: U }, P(3n * E18 / 2n), "Alice bids 1 USDC on name 2 (holds 1.5 PAS)");
  await exec(alice, MR, encX(rA, "setFee", [id2, (E18 * 8n) / 10n]), "transfer fee rises to 0.8 PAS");
  await exec(bob, MR, encX(rA, "approve", [MM, id2]), "Bob approves the market for name 2");
  rec(!(await valid(O, MM)), "C5 offer not valid when the transfer fee rises above what it holds");
  await refused(bob, MM, enc("acceptRequest", [O]), "C6 accepting it refused", 0n, "InvalidDeposit");
  await exec(alice, MR, encX(rA, "setFee", [id2, E18 / 5n]), "transfer fee drops to 0.2 PAS");
  await exec(alice, MG, encX(gA, "setMode", [1n, 0n]), "Registry: clear works (dotNS 2.0)");
  rec(await valid(O, MM), "C7 offer valid again");
  b = { a: await nat(alice.h160), r: await nat(MR), m: await nat(MM), aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160) };
  await exec(bob, MM, enc("acceptRequest", [O]), "Bob accepts");
  a = { a: await nat(alice.h160), r: await nat(MR), m: await nat(MM), aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160) };
  const p2: any = await vr(eA, ME, "getReleasePosition", [id2]);
  rec((await vr(rA, MR, "ownerOf", [id2])) === alice.h160 && p2.recipient === alice.h160 && a.a - b.a === (E18 * 3n) / 10n && a.r - b.r === E18 / 5n && b.m - a.m === (E18 * 3n) / 2n && a.bU - b.bU === U && b.aU - a.aU === 1_200_000n && a.cU - b.cU === 200_000n && (await cleared(id2)) === 1n,
    "C8 offer sale: bidder gets the 0.3 PAS left over back, registrar +0.2, market −1.5, seller +1 USDC, fee 0.20, records cleared");
  // C3 soulbound
  await exec(alice, MR, encX(rA, "mint", [alice.h160, id3]), "mint mock name 3 to Alice");
  await exec(alice, ME, encX(eA, "setPosition", [id3, alice.h160, ZERO, E18]), "name 3 holds a 1 PAS deposit");
  await exec(alice, MR, encX(rA, "approve", [MM, id3]), "Alice approves the market for name 3");
  await exec(alice, MR, encX(rA, "setSoulbound", [id3, true]), "name 3 becomes soulbound");
  await refused(alice, MM, enc("createRequest", [{ isListing: true, tokenId: id3, expiry: exp(), currency: USDC, price: U }]), "C9 listing a soulbound name refused", 0n, "Soulbound");
  await refused(bob, MM, enc("createRequest", [{ isListing: false, tokenId: id3, expiry: exp(), currency: USDC, price: U }]), "C10 bidding on a soulbound name refused", P(E18), "Soulbound");
  await exec(alice, MR, encX(rA, "setSoulbound", [id3, false]), "name 3 no longer soulbound");
  const L3 = await create(alice, MM, { isListing: true, tokenId: id3, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 3 for 1 USDC");
  await exec(alice, MR, encX(rA, "setSoulbound", [id3, true]), "name 3 becomes soulbound after listing");
  rec(!(await valid(L3, MM)), "C11 listing not valid once the name is soulbound");
  await refused(bob, MM, enc("acceptRequest", [L3]), "C12 buying it refused with the same error as on creation (v5, N5)", P(E18), "Soulbound");
  await exec(alice, MR, encX(rA, "setSoulbound", [id3, false]), "name 3 back to normal");
  // broken escrow / registrar
  await exec(alice, ME, encX(eA, "setFollow", [false]), "Escrow: deposit does NOT move with the name");
  await refused(bob, MM, enc("acceptRequest", [L3]), "C13 sale where the deposit does not move to the buyer refused", P(E18), "DepositNotMoved");
  await exec(alice, ME, encX(eA, "setFollow", [true]), "Escrow back to normal");
  await exec(alice, MR, encX(rA, "setLie", [true]), "Registrar: transfer takes the call but does not move the name");
  await refused(bob, MM, enc("acceptRequest", [L3]), "C14 sale where the name does not move refused", P(E18), "TransferNotDone");
  await exec(alice, MR, encX(rA, "setLie", [false]), "Registrar back to normal");
  await exec(alice, ME, encX(eA, "setPosition", [id3, alice.h160, USDC, E18]), "name 3 deposit in another asset");
  rec(!(await valid(L3, MM)), "C15 listing not valid when the deposit is not native");
  await refused(bob, MM, enc("acceptRequest", [L3]), "C16 buying it refused", P(E18), "UnsupportedDeposit");
  await refused(bob, MM, enc("createRequest", [{ isListing: false, tokenId: id3, expiry: exp(), currency: USDC, price: U }]), "C17 bidding on it refused", P(E18), "UnsupportedDeposit");
  await exec(alice, ME, encX(eA, "setPosition", [id3, alice.h160, ZERO, E18]), "name 3 deposit native again");
  await refused(alice, MM, enc("createRequest", [{ isListing: true, tokenId: id3, expiry: exp(), currency: USDC, price: MAX }]), "C18 price so high the fee does not fit refused (FeeTooHigh before SafeCast)", 0n, "FeeTooHigh");
  // gas trick
  await exec(alice, MG, encX(gA, "setMode", [2n, 3000n]), "Registry: clear works but is expensive");
  const full: any = await api.apis.ReviveApi.call(bob.ss58, MM, P(E18), undefined, undefined, viem.hexToBytes(enc("acceptRequest", [L3])), AT);
  const fullOk = full.result.success && (full.result.value.flags & 1) === 0;
  const W = full.weight_required, Wc = full.weight_consumed;
  console.log("  full dry run ok", fullOk, "required", W.ref_time, "consumed", Wc.ref_time);
  let succ = 0, skipped = 0, fails = 0; const lines: string[] = [];
  for (let pct = 20n; pct <= 100n; pct += 4n) {
    const lim = { ref_time: (W.ref_time * pct) / 100n, proof_size: W.proof_size };
    const r: any = await api.apis.ReviveApi.call(bob.ss58, MM, P(E18), lim, undefined, viem.hexToBytes(enc("acceptRequest", [L3])), AT);
    const ok = r.result.success && (r.result.value.flags & 1) === 0;
    if (ok) { succ++; if (r.weight_consumed.ref_time * 10n < Wc.ref_time * 9n) skipped++; } else fails++;
    lines.push(`${pct}%:${ok ? "ok" : "fail"}`);
  }
  console.log("  ", lines.join(" "));
  rec(fullOk && skipped === 0, `C19 gas trick: ${fails} limited dry runs fail, ${succ} succeed, ${skipped} succeed without paying for the clear (must be 0)`);
  await exec(bob, MM, enc("acceptRequest", [L3]), "Bob buys name 3 with enough gas", P(E18));
  rec((await vr(rA, MR, "ownerOf", [id3])) === bob.h160 && (await cleared(id3)) === 1n, "C20 sale with enough gas clears the records");
  await exec(alice, MG, encX(gA, "setMode", [0n, 3000n]), "Registry reset");
  await invariant(MM, "C21 invariant mock market");
  save();
}
if (part === "all" || part === "D") {
  console.log("\n== D. v5: strict transfer-fee quote (N4) and soulbound recheck (N5), mock market", MM);
  const eA = mk.MockEscrow.abi, rA = mk.MockRegistrar.abi;
  const base = BigInt(Date.now()) * 100n + 50n, id4 = base + 4n, id5 = base + 5n;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const vr = (a: any, at: string, fn: string, args: any[]) => view(a, at, fn, args);
  await exec(alice, USDC, encU("approve", [MM, 10n * U]), "Alice approves 10 USDC to the mock market");
  await exec(bob, USDC, encU("approve", [MM, 5n * U]), "Bob approves 5 USDC to the mock market");
  await exec(alice, MR, encX(rA, "mint", [alice.h160, id4]), "mint mock name 4 to Alice");
  await exec(alice, ME, encX(eA, "setPosition", [id4, alice.h160, ZERO, E18]), "name 4 holds a 1 PAS deposit");
  await exec(alice, MR, encX(rA, "setFee", [id4, E18 / 10n]), "name 4 transfer fee 0.1 PAS");
  await exec(alice, MR, encX(rA, "approve", [MM, id4]), "Alice approves the market for name 4");
  const L4 = await create(alice, MM, { isListing: true, tokenId: id4, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 4 for 1 USDC");
  const due = (E18 * 11n) / 10n;
  await exec(alice, MR, encX(rA, "mint", [charlie.h160, id5]), "mint mock name 5 to Charlie");
  const O5 = await create(bob, MM, { isListing: false, tokenId: id5, expiry: exp(), currency: USDC, price: U }, 0n, "Bob bids 1 USDC on name 5 (no deposit, no transfer fee)");
  rec(await valid(O5, MM), "D0 offer on name 5 valid");
  // N4 mode 1: the quote fails WITH an error → never read as free
  await exec(alice, MR, encX(rA, "setQuoteMode", [1n]), "Registrar: quote fails with an error message");
  await refused(alice, MM, enc("transferFeeOf", [id4, bob.h160]), "D1 transferFeeOf refused when the quote fails with an error", 0n, "TransferFeeUnknown");
  rec(!(await valid(O5, MM)) && (await valid(L4, MM)), "D2 offer shows as not valid while the quote is broken; listing still listed (its fee depends on the buyer, checked on acceptance)");
  await refused(bob, MM, enc("acceptRequest", [L4]), "D3 buying it refused (paying only the deposit)", P(E18), "TransferFeeUnknown");
  await refused(bob, MM, enc("acceptRequest", [L4]), "D4 buying it refused (paying deposit + fee)", P(due), "TransferFeeUnknown");
  await refused(bob, MM, enc("createRequest", [{ isListing: false, tokenId: id5, expiry: exp(), currency: USDC, price: U }]), "D5 bidding while the quote is broken refused", 0n, "TransferFeeUnknown");
  // N4 mode 3: the quote runs out of gas → reads as 0, but dotNS checks its own fee: the sale fails, it never gets cheaper
  await exec(alice, MR, encX(rA, "setQuoteMode", [3n]), "Registrar: quote burns all gas");
  const oog = await rcall(bob, MM, enc("acceptRequest", [L4]), P(E18));
  rec(!oog.ok, `D6 buying with only the deposit while the quote runs out of gas refused → ${oog.ok ? "WOULD SUCCEED" : oog.why.slice(0, 120)}`);
  await refused(bob, MM, enc("acceptRequest", [L4]), "D7 paying deposit + real fee is refused too (the market sends 0 to dotNS)", P(due));
  // N4 mode 2: the function does not exist (empty revert) → fee 0, as on a dotNS without transfer fees
  await exec(alice, MR, encX(rA, "setQuoteMode", [2n]), "Registrar: quote function missing (empty revert)");
  rec((await v("transferFeeOf", [id4, bob.h160], MM)) === 0n && (await v("nativeDueFor", [id4, bob.h160], MM)) === E18, "D8 missing quote function reads as fee 0; nativeDueFor = deposit only");
  // back to normal: the listing works again with the real fee
  await exec(alice, MR, encX(rA, "setQuoteMode", [0n]), "Registrar: quote back to normal");
  rec((await v("transferFeeOf", [id4, bob.h160], MM)) === E18 / 10n && (await valid(L4, MM)), "D9 normal quote 0.1 PAS; listing valid again");
  // N5: soulbound after listing, recheck at acceptance with the creation error
  await exec(alice, MR, encX(rA, "setSoulbound", [id4, true]), "name 4 becomes soulbound after listing");
  await refused(bob, MM, enc("acceptRequest", [L4]), "D10 buying a name that became soulbound refused with Soulbound (N5)", P(due), "Soulbound");
  await exec(alice, MR, encX(rA, "setSoulbound", [id4, false]), "name 4 back to normal");
  const b = { a: await nat(alice.h160), r: await nat(MR), aU: await ub(alice.h160), cU: await ub(charlie.h160) };
  await exec(bob, MM, enc("acceptRequest", [L4]), "Bob buys name 4 (1.2 USDC + 1.1 PAS)", P(due));
  const a = { a: await nat(alice.h160), r: await nat(MR), aU: await ub(alice.h160), cU: await ub(charlie.h160) };
  rec((await vr(rA, MR, "ownerOf", [id4])) === bob.h160 && a.a - b.a === E18 && a.r - b.r === E18 / 10n && a.aU - b.aU === U && a.cU - b.cU === 200_000n, "D11 sale after the checks: seller +1 PAS +1 USDC, registrar +0.1 PAS, fee 0.20");
  await exec(bob, MM, enc("cancelRequest", [O5]), "Bob cancels the offer on name 5");
  await invariant(MM, "D12 invariant mock market");
  save();
}
if (part === "all" || part === "E") {
  console.log("\n== E. v6: fee recipient fixed per request (N7), mock market", MM);
  const rA = mk.MockRegistrar.abi;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const base = BigInt(Date.now()) * 100n + 60n, id6 = base + 6n, id7 = base + 7n, id8 = base + 8n, id9 = base + 9n, idA = base + 10n;
  const fro = async (id: bigint) => ((await v("feeRecipientOf", [id], MM)) as string).toLowerCase();
  const lc = (h: string) => h.toLowerCase();
  const usd = async () => ({ a: await ub(alice.h160), b: await ub(bob.h160), c: await ub(charlie.h160) });
  if (lc((await v("feeRecipient", [], MM)) as string) !== lc(charlie.h160)) await exec(alice, MM, enc("setFeeRecipient", [charlie.h160]), "Setup: fee recipient back to Charlie (left over from an interrupted run)");
  rec(lc((await v("feeRecipient", [], MM)) as string) === lc(charlie.h160), "E0 fee recipient at start is Charlie");
  if ((await ub(bob.h160)) < 6n * U) await exec(alice, USDC, encU("transfer", [bob.h160, 6n * U]), "Alice tops up Bob with 6 test USDC (public dev account ran low)");
  await exec(bob, USDC, encU("approve", [MM, 10n * U]), "Bob approves 10 USDC to the mock market");
  for (const id of [id6, id7, id8, id9, idA]) await exec(alice, MR, encX(rA, "mint", [alice.h160, id]), "mint a mock name to Alice");
  for (const id of [id6, id8, id9, idA]) await exec(alice, MR, encX(rA, "approve", [MM, id]), "Alice approves the market for one name");
  const L6 = await create(alice, MM, { isListing: true, tokenId: id6, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 6 for 1 USDC");
  const O7 = await create(bob, MM, { isListing: false, tokenId: id7, expiry: exp(), currency: USDC, price: U }, 0n, "Bob bids 1 USDC on Alice's name 7");
  rec((await fro(L6)) === lc(charlie.h160) && (await fro(O7)) === lc(charlie.h160), "E1 listing and offer store Charlie as their fee recipient");
  await refused(bob, MM, enc("setFeeRecipient", [bob.h160]), "E2 only the owner can change the fee recipient", 0n, "Ownable");
  await exec(alice, MM, enc("setFeeRecipient", [bob.h160]), "Owner sets the fee recipient to Bob");
  rec(lc((await v("feeRecipient", [], MM)) as string) === lc(bob.h160) && (await fro(L6)) === lc(charlie.h160) && (await fro(O7)) === lc(charlie.h160), "E3 new recipient Bob; the open listing and offer still say Charlie");
  const L8 = await create(alice, MM, { isListing: true, tokenId: id8, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 8 for 1 USDC after the change");
  rec((await fro(L8)) === lc(bob.h160), "E4 a new listing stores Bob");
  let b = await usd();
  await exec(bob, MM, enc("acceptRequest", [L6]), "Bob buys name 6 (old listing)");
  let a = await usd();
  rec(a.a - b.a === U && b.b - a.b === 1_200_000n && a.c - b.c === 200_000n, `E5 old listing: fee 0.20 to Charlie (Charlie +${a.c - b.c}, Alice +${a.a - b.a}, Bob -${b.b - a.b})`);
  await exec(alice, MR, encX(rA, "approve", [MM, id7]), "Alice approves the market for name 7");
  b = await usd();
  await exec(alice, MM, enc("acceptRequest", [O7]), "Alice accepts Bob's old offer on name 7");
  a = await usd();
  rec(a.a - b.a === U && b.b - a.b === 1_200_000n && a.c - b.c === 200_000n, `E6 old offer: fee 0.20 to Charlie (Charlie +${a.c - b.c}, Alice +${a.a - b.a}, Bob -${b.b - a.b})`);
  b = await usd();
  await exec(bob, MM, enc("acceptRequest", [L8]), "Bob buys name 8 (new listing)");
  a = await usd();
  rec(a.a - b.a === U && b.b - a.b === U && a.c === b.c, `E7 new listing: fee 0.20 to Bob (Bob pays 1.20, gets 0.20 back as recipient; Charlie +${a.c - b.c})`);
  rec((await fro(L6)) === ZERO && (await fro(O7)) === ZERO && (await fro(L8)) === ZERO, "E8 stored recipients are removed after the sale");
  const L9 = await create(alice, MM, { isListing: true, tokenId: id9, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 9");
  await exec(alice, MM, enc("cancelRequest", [L9]), "Alice cancels it");
  rec((await fro(L9)) === ZERO, "E9 stored recipient removed on cancel");
  await exec(alice, MM, enc("setFeeSchedule", [[{ upTo: MAX, bps: 0 }]]), "Owner sets the fee to 0 %");
  const LA = await create(alice, MM, { isListing: true, tokenId: idA, expiry: exp(), currency: USDC, price: U }, 0n, "Alice lists name 10 without a fee");
  rec((await fro(LA)) === ZERO && BigInt((await req(LA, MM)).fee) === 0n, "E10 a request without a fee stores no recipient");
  b = await usd();
  await exec(bob, MM, enc("acceptRequest", [LA]), "Bob buys name 10 (no fee)");
  a = await usd();
  rec(a.a - b.a === U && b.b - a.b === U && a.c === b.c, "E11 sale without a fee: only the price moves");
  await exec(alice, MM, enc("setFeeSchedule", [TIERS]), "Owner restores the fee schedule");
  await exec(alice, MM, enc("setFeeRecipient", [charlie.h160]), "Owner sets the fee recipient back to Charlie");
  await exec(bob, USDC, encU("approve", [MM, 0n]), "Bob sets his allowance back to 0");
  await invariant(MM, "E12 invariant mock market");
  save();
}
save();
console.log(`\n${results.filter((l) => l.startsWith("PASS")).length} PASS, ${results.filter((l) => l.startsWith("FAIL")).length} FAIL`);
process.exit(0);
