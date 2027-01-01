// Local tests of NameRent + NameLink + NameWeb with jumps in time. No network, no real keys.
// Usage: node test.mjs <rent-with-mocks.json> [part of a title, to run only those parts]
import fs from "node:fs";
import { createVM } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { Common, Mainnet, Hardfork } from "@ethereumjs/common";
import { createAddressFromString as A, Account, hexToBytes, bytesToHex } from "@ethereumjs/util";
import * as V from "viem";

const art = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const abi = [...art.NameRent.abi, ...art.RentFees.abi, ...art.NameLink.abi, ...art.NameWeb.abi, ...art.RentMockUsdc.abi, ...art.RentMockDotns.abi, ...art.RentMockBidder.abi];
const errors = abi.filter((x) => x.type === "error");
const common = new Common({ chain: Mainnet, hardfork: Hardfork.Paris });
const DAY = 86400, U = 1_000_000n, E = 10n ** 18n, MAX = V.maxUint256;
const acct = (n) => V.getAddress("0x" + n.toString(16).padStart(40, "0"));
const [admin, fees, server, mgr, ann, ben, cas, dan, any] = [0xa1, 0xa2, 0xa3, 0xa4, 0xb1, 0xb2, 0xb3, 0xb4, 0xc1].map((x) => acct(x * 65537));
const ZERO = V.zeroHash, HASH = "0xe301017012" + "20" + "ab".repeat(32), HASH2 = "0xe301017012" + "20" + "cd".repeat(32);
let vm, t, passed = 0, failed = 0;

const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); c ? passed++ : failed++; };
async function raw(from, to, data, value = 0n) {
  const r = await vm.evm.runCall({ caller: A(from), origin: A(from), to: to ? A(to) : undefined, data: hexToBytes(data), value, gasLimit: 60_000_000n, block: createBlock({ header: { timestamp: BigInt(t), number: 1n, gasLimit: 100_000_000n } }, { common }) });
  const x = r.execResult;
  if (x.exceptionError) {
    const d = bytesToHex(x.returnValue);
    let n = x.exceptionError.error;
    if (d.length > 2) try { const q = V.decodeErrorResult({ abi: [...errors, ...V.parseAbi(["error Error(string)", "error Panic(uint256)"])], data: d }); n = q.errorName + (q.args?.length ? `(${q.args})` : ""); } catch { n = d; }
    throw new Error(n);
  }
  return { out: bytesToHex(x.returnValue), gas: x.executionGasUsed, logs: x.logs ?? [], at: r.createdAddress?.toString() };
}
/** NameRent uses one fixed library (RentFees): its address goes into the code before it is placed. */
const linked = (code) => code.replace(/__\$[0-9a-f]{34}\$__/g, () => LIB.slice(2).toLowerCase());
const deploy = async (name, args) => (await raw(admin, null, V.encodeDeployData({ abi: art[name].abi, bytecode: linked(art[name].bytecode), args }))).at;
const enc = (fn, args = []) => V.encodeFunctionData({ abi, functionName: fn, args });
async function call(from, to, fn, args = [], value = 0n) {
  const r = await raw(from, to, enc(fn, args), value);
  r.names = r.logs.map((l) => { try { return V.decodeEventLog({ abi, topics: l[1].map((x) => bytesToHex(x)), data: bytesToHex(l[2]) }).eventName; } catch { return "?"; } });
  return r;
}
const get = async (to, fn, args = []) => V.decodeFunctionResult({ abi, functionName: fn, args, data: (await raw(any, to, enc(fn, args))).out });
async function no(why, from, to, fn, args, label, value = 0n) {
  try { await call(from, to, fn, args, value); ok(false, `${label}: was NOT refused`); } catch (e) { ok(e.message.startsWith(why), `${label}: refused (${e.message})`); }
}
const back = async (who, to) => { for (const c of [C, NATIVE]) await call(who, to, "withdraw", [c]); };
const coins = async (a) => (await vm.stateManager.getAccount(A(a)))?.balance ?? 0n;

let R, L, W, D, C, C2, LIB;
const NATIVE = V.zeroAddress;
const TLD = V.keccak256(V.concat([ZERO, V.keccak256(V.toHex("dot"))]));
const node = (l) => V.keccak256(V.concat([TLD, V.keccak256(V.toHex(l))]));
const info = (l) => get(R, "infoOf", [node(l)]);
const site = (l) => get(W, "siteOf", [node(l)]);
const usd = (a) => get(C, "balanceOf", [a]);
const goesTo = (l) => get(D, "addressOf", [node(l)]);
const hashOf = (l) => get(D, "contenthash", [node(l)]);
const T = [30, 365, 30, 30, 7, 7, 7].map((d) => d * DAY);
const times = { month: T[0], year: T[1], grace: T[2], quarantine: T[3], review: T[4], linkDelay: T[6] }, webTimes = { month: T[0], year: T[1], grace: T[5], notice: 30 * DAY };
const RATE = { month: 3n * U, year: 24n * U }, WEB = { month: 7n * U, year: 60n * U }, SET = 75n * E;
/** An offer without limits on the service fee, the rent and the time that is left. */
const ANY = [V.maxUint128, V.maxUint128, 0];
const TIERS = [{ upTo: 1000n * U, bps: 500 }, { upTo: V.maxUint128, bps: 250 }];

async function setup(clear = false) {
  vm = await createVM({ common });
  t = 1_800_000_000;
  for (const a of [admin, fees, server, mgr, ann, ben, cas, dan, any]) await vm.stateManager.putAccount(A(a), new Account(0n, 1000n * E));
  C = await deploy("RentMockUsdc", []); C2 = await deploy("RentMockUsdc", []);
  D = await deploy("RentMockDotns", [TLD]);
  if (clear) await call(admin, D, "set", [10n * E, 0n, true]);
  LIB = await deploy("RentFees", []);
  R = await deploy("NameRent", [admin, fees, [C, C2], times, RATE, TIERS]);
  L = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]);
  await call(admin, R, "proposeLink", [L]);
  await call(admin, R, "setAccounts", [fees, V.zeroAddress]);
  W = await deploy("NameWeb", [R, [C, C2], server, webTimes, WEB, SET]);
  await call(admin, R, "proposeWeb", [W]);
  await call(admin, R, "setManager", [mgr, true]);
  for (const a of [ann, ben, cas, dan]) for (const c of [R, W]) await call(a, C2, "approve", [c, MAX]);
  for (const a of [ann, ben, cas, dan]) { await call(ann, C, "mint", [a, 1000n * U]); await call(a, C, "approve", [R, MAX]); await call(a, C, "approve", [W, MAX]); }
}
/** Step 1 goes through NameLink, like the app does it. */
async function commit(who, label, secret = ZERO, link = L, direct = false) {
  const s = await get(R, "secretFor", [who, secret]);
  await call(who, direct ? D : link, "commit", [V.keccak256(V.encodeAbiParameters(V.parseAbiParameters("string,address,bytes32,bool,uint256,uint256"), [label, link, s, false, 10n * E, 1n]))]);
}
const rentArgs = (label, yearly = false, max = 24n * U, coin = C) => [label, yearly, ZERO, 10n * E, 1n, ZERO, max, coin];
async function rent(who, label, yearly = false) { await commit(who, label); return call(who, R, "rentNew", rentArgs(label, yearly), 10n * E); }
/** Rent a name and let it come back: the tenant stops and the month passes. */
async function freed(label) { await rent(ann, label); await call(ann, R, "setPlan", [node(label), false, true, C]); t += T[0]; return call(any, R, "collect", [node(label)]); }

const only = process.argv[3];
async function part(name, f) { if (only && !name.includes(only)) return; console.log(`\n== ${name}`); try { await f(); } catch (e) { ok(false, `${name}: stopped: ${e.message}\n${e.stack?.split("\n")[2]}`); } }

await part("rent", async () => {
  await setup();
  await commit(ann, "koffie");
  await no("Error(no commitment", ben, R, "rentNew", rentArgs("koffie"), "someone copies a pending registration", 10n * E);
  await no("WrongEntry", ann, R, "rentNew", rentArgs("koffie"), "too little deposit", 9n * E);
  await no("PriceChanged", ann, R, "rentNew", rentArgs("koffie", false, 2n * U), "rent above what the tenant agreed", 10n * E);
  const r = await call(ann, R, "rentNew", rentArgs("koffie"), 10n * E);
  console.log("gas rentNew", r.gas);
  let i = await info("koffie");
  ok(i.lease.tenant === ann && i.lease.paidUntil === t + T[0] && i.label === "koffie", "Ann rents for a month");
  ok((await usd(fees)) === 3n * U && (await usd(ann)) === 997n * U, "3 USDC to our income account");
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(node("koffie"))]), L), "our contract owns the name");
  ok((await goesTo("koffie")) === ann, "payments to the name go to Ann, not to our contract");
  await no("Taken", ben, R, "rentNew", rentArgs("koffie"), "renting a rented name", 10n * E);
  await no("NotFree", ben, R, "rentAgain", [node("koffie"), false, 99n * U, C], "renting a rented name another way", 10n * E);
  await no("NotFree", ben, R, "bid", [node("koffie"), false, 50n * U, 3n * U, C], "a quarantine bid on a rented name", 10n * E);
  await no("NotDue", any, R, "collect", [node("koffie")], "collecting too early");
  await rent(ben, "thee", true);
  ok((await usd(ben)) === 976n * U && (await info("thee")).lease.paidUntil === t + T[1], "Ben rents for a year: 24 USDC");
  await commit(cas, "arm"); await call(cas, C, "burn", [cas]);
  await no("NotPaid", cas, R, "rentNew", rentArgs("arm"), "renting without USDC", 10n * E);
  await call(admin, R, "setPaused", [true]);
  await commit(ann, "nieuw");
  await no("Paused", ann, R, "rentNew", rentArgs("nieuw"), "renting while paused", 10n * E);
  await call(admin, R, "setPaused", [false]);
});

await part("records", async () => {
  const n = node("koffie");
  await call(ann, R, "setContenthash", [n, HASH]);
  await call(ann, R, "setText", [n, "url", "https://x"]);
  await call(ann, R, "setText", [n, "url", "https://y"]);
  ok((await hashOf("koffie")) === HASH && (await get(D, "text", [n, "url"])) === "https://y", "the tenant sets website and text");
  ok((await get(L, "keysOf", [n])).length === 1, "the same key counts once");
  await no("NotTenant", ben, R, "setContenthash", [n, HASH], "someone else changes the website");
  await no("NotTenant", ben, R, "setText", [n, "url", "z"], "someone else changes a text");
  await call(ann, R, "setAddress", [n, cas]); ok((await goesTo("koffie")) === cas, "the tenant chooses another wallet for payments");
  await no("NotTenant", ben, R, "setAddress", [n, ben], "someone else changes the wallet for payments");
  await no("NotCore", ann, L, "setContenthash", [n, HASH], "the tenant goes round our contract");
  await no("NotCore", admin, L, "move", [n, admin], "the owner takes the name out directly");
  for (let k = 1; k < 12; k++) await call(ann, R, "setText", [n, "k" + k, "v".repeat(500)]);
  await no("TooManyKeys", ann, R, "setText", [n, "k99", "v"], "a 13th text");
  await no("TooLong", ann, R, "setText", [n, "url", "v".repeat(513)], "a text that is too long");
  await no("TooLong", ann, R, "setContenthash", [n, "0x" + "00".repeat(129)], "a website link that is too long");
});

await part("collect, top up, lapse", async () => {
  const n = node("koffie"), u0 = await usd(ann);
  t += T[0];
  const r = await call(any, R, "collect", [n]);
  ok(r.names.includes("Collected") && u0 - (await usd(ann)) === 3n * U, "the second month is taken by a stranger who runs the job");
  await no("NotDue", any, R, "collect", [n], "a second time for the same month");
  await call(admin, R, "setRates", [{ month: 9n * U, year: 90n * U }]);
  t += T[0];
  await call(any, R, "collect", [n]);
  ok(u0 - (await usd(ann)) === 6n * U, "a higher price does not touch a running lease");
  await call(admin, R, "setRates", [RATE]);
  const end = (await info("koffie")).lease.paidUntil;
  await call(ann, C, "burn", [ann]);
  t = end + 5;
  ok((await call(any, R, "collect", [n])).names.includes("Missed"), "no money: only a notice");
  ok((await hashOf("koffie")) === HASH, "the website stays on in the time to top up");
  t = end + 20 * DAY; await call(ann, C, "mint", [ann, 3n * U]);
  await call(any, R, "collect", [n]);
  ok((await info("koffie")).lease.paidUntil === end + T[0], "topped up after 20 days: the month counts from the old end date");
  t = end + T[0];
  ok((await call(any, R, "collect", [n])).names.includes("Missed") && (await info("koffie")).lease.missedAt === t, "the time to top up starts at the first payment that fails");
  t += T[2] - 1;
  await call(any, R, "collect", [n]);
  ok((await info("koffie")).lease.tenant === ann, "one second before the 30 days are over: still the tenant");
  t += 1;
  const f = await call(any, R, "collect", [n]);
  console.log("gas lapse with 12 texts", f.gas);
  const i = await info("koffie");
  ok(f.names.includes("CameFree") && i.lease.tenant === V.zeroAddress && i.freed.bidEnds === t + T[3], "after 30 days the lease ends and the quarantine of 30 days starts");
  ok((await hashOf("koffie")) === "0x" && (await get(D, "text", [n, "url"])) === "" && (await get(D, "text", [n, "k7"])) === "", "website and texts are gone, also without `clear`");
  ok((await goesTo("koffie")) === V.zeroAddress, "payments to the name go nowhere now");
  await no("NotTenant", ann, R, "setText", [n, "url", "x"], "the old tenant writes again");
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(n)]), L), "the name is still ours");
});

await part("quarantine and bids", async () => {
  const n = node("koffie"), start = t;
  await call(ben, C, "mint", [ben, 1000n * U]);
  await no("OnlyBids", ben, R, "rentAgain", [n, false, 999n * U, C], "renting in quarantine", 10n * E);
  await no("BidTooLow", ben, R, "bid", [n, false, 24n * U - 1n, 3n * U, C], "a bid below 24 USDC", 10n * E);
  await no("WrongEntry", ben, R, "bid", [n, false, 24n * U, 3n * U, C], "a bid without the entry amount");
  await no("PriceChanged", ben, R, "bid", [n, false, 24n * U, 2n * U, C], "a bid with a lower rent", 10n * E);
  const b0 = await usd(ben), c0 = await coins(ben);
  await call(ben, R, "bid", [n, false, 24n * U, 3n * U, C], 10n * E);
  ok(b0 - (await usd(ben)) === 27n * U && c0 - (await coins(ben)) === 10n * E, "Ben bids 24 USDC: bid, first month and entry amount are set aside");
  await no("BidTooLow", dan, R, "bid", [n, true, 25n * U - 1n, 24n * U, C], "a bid that is hardly higher", 10n * E);
  await no("NotManager", ben, R, "setPrice", [n, 24n * U, 1n, 1n], "a stranger sets the price");
  await no("BadValue", mgr, R, "setPrice", [n, 23n * U, 0n, 0n], "an own price below 24 USDC");
  t = start + 3 * DAY;
  await call(mgr, R, "setPrice", [n, 100n * U, 5n * U, 0n]);
  ok((await info("koffie")).bid.bidder === V.zeroAddress && (await get(R, "owed", [C, ben])) === 27n * U, "an own price in the first 7 days pays the bid back in full");
  await back(ben, R);
  ok((await usd(ben)) === b0 && (await coins(ben)) === c0, "Ben has everything back");
  await no("Nothing", ben, R, "withdraw", [C], "withdrawing twice");
  await no("BidTooLow", ben, R, "bid", [n, false, 99n * U, 5n * U, C], "a bid below the own price", 10n * E);
  await call(ben, R, "bid", [n, false, 100n * U, 5n * U, C], 10n * E);
  t = start + 8 * DAY;
  await no("HasBid", mgr, R, "setPrice", [n, 500n * U, 0n, 0n], "changing the price after 7 days with a bid on it");
  await no("BiddingOpen", any, R, "settle", [n], "ending the bids early");
  t = start + T[3] - 60;
  await call(dan, R, "bid", [n, true, 105n * U, 24n * U, C], 10n * E);
  ok((await info("koffie")).freed.bidEnds === t + 600, "a late bid adds time up to 10 minutes");
  t += 599; await no("BiddingOpen", any, R, "settle", [n], "ending inside the extra time");
  t += 1; await no("BiddingOver", ben, R, "bid", [n, false, 900n * U, 5n * U, C], "a bid after the end", 10n * E);
  await no("HasBid", ben, R, "rentAgain", [n, false, 999n * U, C], "renting past the winner", 10n * E);
  const f0 = await usd(fees), g0 = await coins(fees);
  await call(any, R, "settle", [n]);
  const i = await info("koffie");
  ok(i.lease.tenant === dan && i.lease.yearly && i.lease.paidUntil === t + T[1], "the highest bidder is the tenant, for a year");
  ok((await goesTo("koffie")) === dan, "payments to the name go to the winner");
  ok((await usd(fees)) - f0 === 129n * U && (await coins(fees)) - g0 === 10n * E, "bid, first year and entry amount are our income");
  ok(i.lease.rates.month === 5n * U && i.lease.rates.year === 24n * U, "the own month rent belongs to the lease, the year rent is the normal one");
  await no("NoBid", any, R, "settle", [n], "settling twice");
  await back(ben, R);
  ok((await usd(ben)) === b0 && (await coins(ben)) === c0, "the loser has everything back");
  ok((await usd(R)) === 0n && (await coins(R)) === 0n, "nothing stays behind in the contract");
});

await part("stop, and rent after the quarantine", async () => {
  await setup(true);
  const f = await freed("boek"), n = node("boek");
  ok(f.names.includes("CameFree") && (await get(D, "clears")) === 2n, "stopped: the lease ends at the paid date, `clear` is used where it exists (at the start and at the end)");
  const s = t; t = s + T[3] - 1;
  await no("OnlyBids", ben, R, "rentAgain", [n, false, 99n * U, C], "renting one second too early", 10n * E);
  t += 1;
  await no("BiddingOver", ben, R, "bid", [n, false, 24n * U, 3n * U, C], "bidding after the quarantine", 10n * E);
  await call(admin, D, "set", [15n * E, 0n, true]);
  await no("WrongEntry", ben, R, "rentAgain", [n, false, 99n * U, C], "the entry amount follows the deposit of today", 10n * E);
  const g0 = await coins(fees);
  await call(ben, R, "rentAgain", [n, false, 3n * U, C], 15n * E);
  ok((await coins(fees)) - g0 === 15n * E && (await usd(ben)) === 997n * U, "no bids and no own price: rented at the normal rent plus entry amount");
  ok((await goesTo("boek")) === ben, "payments to the name go to the next tenant");
  await call(admin, D, "set", [10n * E, 0n, true]);
  await freed("pen"); await call(mgr, R, "setPrice", [node("pen"), 200n * U, 0n, 40n * U]); t += T[3];
  await no("PriceChanged", cas, R, "rentAgain", [node("pen"), true, 239n * U, C], "own price above what was agreed", 10n * E);
  await call(cas, R, "rentAgain", [node("pen"), true, 240n * U, C], 10n * E);
  ok((await usd(cas)) === 760n * U, "own price 200 plus own year rent 40");
  await freed("weg");
  await no("TooEarly", admin, R, "takeOut", [node("weg"), admin], "taking a name out during quarantine");
  t += T[3]; await call(admin, R, "takeOut", [node("weg"), dan]);
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(node("weg"))]), dan), "an empty name can be taken out after the quarantine");
  await no("NotFree", admin, R, "takeOut", [n, admin], "the owner takes a rented name");
  await no("NotFree", mgr, R, "setPrice", [n, 100n * U, 0n, 0n], "an own price on a rented name");
});

await part("offers", async () => {
  await setup();
  await rent(ann, "fiets"); const n = node("fiets");
  await call(ann, R, "setContenthash", [n, HASH]);
  await no("BadValue", ann, R, "makeOffer", [n, 500n * U, false, t + DAY, C, ...ANY], "an offer to yourself", 10n * E);
  await no("WrongEntry", ben, R, "makeOffer", [n, 500n * U, false, t + DAY, C, ...ANY], "an offer without the entry amount");
  await call(ben, R, "makeOffer", [n, 500n * U, true, t + DAY, C, ...ANY], 10n * E);
  await call(cas, R, "makeOffer", [n, 300n * U, false, t + DAY, C, ...ANY], 10n * E);
  ok((await usd(ben)) === 1000n * U, "the USDC of an offer stays in the wallet");
  await no("NotTenant", cas, R, "acceptOffer", [0n], "someone else accepts");
  await call(admin, R, "setTiers", [[{ upTo: V.maxUint128, bps: 2500 }]]);
  const a0 = await usd(ann), g0 = await coins(fees), end = (await info("fiets")).lease.paidUntil;
  await call(ann, R, "acceptOffer", [0n]);
  const i = await info("fiets");
  ok(i.lease.tenant === ben && i.lease.paidUntil === end && i.lease.yearly, "Ben takes over, the paid time goes along");
  ok((await usd(ann)) - a0 === 500n * U && (await usd(ben)) === 475n * U, "Ann gets the full offer; Ben pays 5% on top, as it was when he offered");
  ok((await coins(fees)) - g0 === 10n * E, "the entry amount is paid again on a takeover");
  ok((await hashOf("fiets")) === "0x", "what Ann had on the name is gone");
  ok((await goesTo("fiets")) === ben, "payments to the name go to Ben");
  await no("OfferGone", ben, R, "acceptOffer", [1n], "the new tenant accepts an offer that was meant for Ann");
  await no("OfferGone", ann, R, "withdrawOffer", [1n], "someone else withdraws the offer");
  const c0 = await coins(cas); await call(cas, R, "withdrawOffer", [1n]);
  ok((await coins(cas)) - c0 === 10n * E, "Cas has the entry amount back");
  await no("OfferGone", cas, R, "withdrawOffer", [1n], "withdrawing an offer twice");
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + DAY, C, ...ANY], 10n * E);
  t += DAY; await no("OfferGone", ben, R, "acceptOffer", [2n], "accepting an offer that ended");
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + 90 * DAY, C, ...ANY], 10n * E);
  await call(dan, C, "burn", [dan]);
  await no("NotPaid", ben, R, "acceptOffer", [3n], "the bidder has no money left");
  ok((await info("fiets")).lease.tenant === ben, "then nothing changes");
  await call(dan, C, "mint", [dan, 1000n * U]); t = end;
  await no("NotPaid", ben, R, "acceptOffer", [3n], "selling a lease with rent due");
  ok((await get(R, "feeFor", [2000n * U])) === 500n * U, "service fee counts per part");
});

await part("website: order, online, renew, stop", async () => {
  await setup();
  await rent(ann, "site", true); const n = node("site"), P = "s1:" + "ab".repeat(32);
  await no("SiteOff", server, W, "publish", [n, HASH], "the server puts a page on a name without website");
  await no("PriceChanged", ann, W, "start", [n, false, P, 6n * U, C], "website above what was agreed", SET);
  await no("WrongFee", ann, W, "start", [n, false, P, 7n * U, C], "website without the storage fee");
  await no("TooLong", ann, W, "start", [n, false, "x".repeat(513), 7n * U, C], "a page text that is too long", SET);
  await no("NotTenant", ben, W, "start", [n, false, P, 7n * U, C], "someone else orders the website", SET);
  const g0 = await coins(server), f0 = await usd(fees);
  await call(ann, W, "start", [n, false, P, 7n * U, C], SET);
  ok((await usd(ann)) === 969n * U && (await usd(W)) === 7n * U && (await coins(W)) === SET, "7 USDC and 75 DOT wait in the contract");
  ok((await usd(fees)) === f0 && (await coins(server)) === g0, "nobody has that money yet");
  await no("NotPublisher", ann, W, "publish", [n, HASH], "someone else publishes");
  await no("BadValue", server, W, "publish", [n, "0x"], "the server takes the money without a page");
  await no("NotWeb", server, R, "setWebsite", [n, HASH], "the server goes round the website contract");
  await no("TooEarly", ann, W, "cancel", [n], "the tenant cancels at once");
  await no("NotTenant", ben, W, "cancel", [n], "someone else cancels");
  await no("WebOn", ann, R, "setContenthash", [n, HASH2], "an own link next to our page");
  t += 3600;
  const r = await call(server, W, "publish", [n, HASH]); console.log("gas first publish", r.gas);
  let s = await site("site");
  ok((await hashOf("site")) === HASH && s.live && s.from === t && s.paidUntil === t + T[0], "online: the month starts now, not at the order");
  ok((await usd(fees)) - f0 === 7n * U && (await coins(server)) - g0 === SET && (await coins(W)) === 0n && (await usd(W)) === 0n, "7 USDC is income, 75 DOT goes to the server that paid the network");
  await call(server, W, "publish", [n, HASH2]); ok((await coins(server)) - g0 === SET && (await site("site")).paidUntil === s.paidUntil, "publishing again costs and changes nothing");
  await no("SiteOff", server, W, "cancel", [n], "the server cancels a running website");
  await no("SiteOn", ann, W, "start", [n, false, P, 7n * U, C], "ordering twice", SET);
  await no("NotTenant", ben, W, "setPage", [n, "x"], "someone else changes the design");
  await call(ann, W, "setPage", [n, ""]); ok((await site("site")).page === "", "the tenant changes the design, without a payment");
  t = s.paidUntil;
  ok((await call(any, W, "collect", [n])).names.join() === "Collected" && (await usd(ann)) === 962n * U, "the next month: 7 USDC, no storage fee");
  await no("NotDue", any, W, "collect", [n], "a second time for the same month");
  await call(ann, C, "burn", [ann]); t += T[0];
  await call(any, W, "collect", [n]); ok((await hashOf("site")) === HASH2, "not paid: stays on for 7 days");
  t += T[5]; await call(any, W, "collect", [n]);
  ok((await hashOf("site")) === "0x" && !(await site("site")).on && (await info("site")).lease.tenant === ann, "then the page is off, the name stays rented");
  await call(ann, R, "setContenthash", [n, HASH2]); ok((await hashOf("site")) === HASH2, "the tenant can use an own website again");
  await rent(ben, "web2"); const m = node("web2");
  await call(ben, W, "start", [m, false, P, 7n * U, C], SET); await call(server, W, "publish", [m, HASH]);
  await call(ben, W, "setPlan", [m, false, true, C]);
  t += T[0]; await call(any, W, "collect", [m]);
  ok(!(await site("web2")).on && (await hashOf("web2")) === "0x" && (await info("web2")).lease.tenant === ben, "website stopped at the end of the month, the name goes on");
});

await part("website: money back", async () => {
  await setup();
  for (const [w, l] of [[ann, "een"], [ben, "twee"], [cas, "drie"], [dan, "vier"]]) await rent(w, l, true);
  const [a, b, c, d] = ["een", "twee", "drie", "vier"].map(node);
  await call(ann, W, "start", [a, false, "", 7n * U, C], SET);
  await call(server, W, "cancel", [a]);
  ok((await get(W, "owed", [C, ann])) === 7n * U && (await get(W, "owed", [NATIVE, ann])) === SET && !(await site("een")).on, "the server refuses an order: everything waits for the tenant");
  const c0 = await coins(ann); await back(ann, W);
  ok((await usd(ann)) === 976n * U && (await coins(ann)) - c0 === SET, "Ann has 7 USDC and 75 DOT back");
  await no("Nothing", ann, W, "withdraw", [C], "taking it back twice");
  await call(ben, W, "start", [b, true, "", 60n * U, C], SET); await call(ben, W, "setPlan", [b, false, false, C]);
  t += T[5]; await call(ben, W, "cancel", [b]); ok((await get(W, "owed", [C, ben])) === 60n * U, "nothing online after 7 days: the tenant cancels");
  await call(cas, W, "start", [c, false, "", 7n * U, C], SET);
  t += T[0]; await call(any, W, "collect", [c]);
  ok((await get(W, "owed", [NATIVE, cas])) === SET && !(await site("drie")).on, "never online: the job gives everything back");
  await call(dan, W, "start", [d, true, "", 60n * U, C], SET); await call(server, W, "publish", [d, HASH]);
  await no("NotOwner", server, W, "stopAndRefund", [d], "the server stops a running website");
  await no("NotPaid", admin, W, "stopAndRefund", [d], "stopping without paying back");
  await call(admin, C, "mint", [admin, 100n * U]); await call(admin, C, "approve", [W, MAX]);
  t += 73 * DAY; await call(admin, W, "stopAndRefund", [d]);
  ok((await usd(dan)) === 1000n * U - 24n * U - 60n * U + 48n * U && (await hashOf("vier")) === "0x", "stopped after a fifth of the year: 48 of 60 USDC back");
});

await part("website: storage part", async () => {
  await setup();
  await rent(ann, "maand", true); await rent(ben, "jaar", true);
  const [m, y] = [node("maand"), node("jaar")];
  await call(ann, W, "start", [m, false, "", 7n * U, C], SET); await call(ben, W, "start", [y, true, "", 60n * U, C], SET);
  for (const n of [m, y]) await call(server, W, "publish", [n, HASH]);
  const t0 = t;
  await no("NotOwner", server, W, "proposeStorageRates", [{ month: 1n, year: 1n }, "x"], "the server raises the storage part");
  await no("BadValue", admin, W, "proposeStorageRates", [{ month: 1n, year: 1n }, ""], "a storage part without a reason");
  t = t0 + 10 * DAY; await call(admin, W, "proposeStorageRates", [{ month: 50n * U, year: 500n * U }, "The network asks a fee every two weeks."]);
  t = t0 + T[0]; await call(any, W, "collect", [m]);
  ok((await usd(ann)) === 962n * U, "within 30 days of the notice: the old price");
  t = t0 + 2 * T[0] + 20 * DAY; await call(any, W, "collect", [m]);
  ok((await usd(ann)) === 905n * U, "after the notice: 7 fixed + 50 storage, no maximum");
  ok((await get(W, "nextPrice", [y])) === 560n * U && (await usd(ben)) === 916n * U, "a paid year stays as it is; the next one costs 560");
  await call(admin, W, "setRates", [{ month: 20n * U, year: 200n * U }]);
  ok((await get(W, "nextPrice", [m])) === 57n * U, "a new fixed part does not touch a running website");
  await call(admin, W, "proposeStorageRates", [{ month: 0n, year: 0n }, "The fee is gone."]);
  t = (await site("maand")).paidUntil; await call(any, W, "collect", [m]); ok((await usd(ann)) === 848n * U, "lower again: also only after the notice");
  t = (await site("maand")).paidUntil; await call(any, W, "collect", [m]); ok((await usd(ann)) === 841n * U, "and then it goes down");
  await no("NotPublisher", ann, W, "setSetupFee", [1n], "a stranger changes the storage fee");
  await call(server, W, "setSetupFee", [80n * E]); await rent(cas, "nieuw", true);
  await no("WrongFee", cas, W, "start", [node("nieuw"), false, "", 20n * U, C], "the old storage fee", SET);
  await call(cas, W, "start", [node("nieuw"), false, "", 20n * U, C], 80n * E); ok((await site("nieuw")).setup === 80n * E, "a new storage fee counts for new websites");
});

await part("website: when the name ends", async () => {
  await setup();
  await rent(ann, "weg"); const n = node("weg");
  await call(ann, W, "start", [n, true, "", 60n * U, C], SET); await call(server, W, "publish", [n, HASH]);
  await call(ann, R, "setPlan", [n, false, true, C]); t = (await info("weg")).lease.paidUntil;
  const u0 = await usd(ann); await call(any, R, "collect", [n]);
  ok((await hashOf("weg")) === "0x" && !(await site("weg")).on && (await usd(ann)) === u0, "the name stops: the website is gone at once, nothing more is taken");
  await no("SiteOff", server, W, "publish", [n, HASH], "the server publishes on a name that stopped");
  await rent(ann, "koop"); const k = node("koop");
  await call(ann, W, "start", [k, false, "", 7n * U, C], SET);
  await call(ben, R, "makeOffer", [k, 100n * U, false, t + DAY, C, ...ANY], 10n * E);
  await call(ann, R, "acceptOffer", [(await get(R, "offerCount")) - 1n]);
  ok(!(await site("koop")).on && (await get(W, "owed", [NATIVE, ann])) === SET, "name sold before the page was online: Ann gets the website money back, not Ben");
  await call(ben, W, "start", [k, false, "", 7n * U, C], SET); ok((await site("koop")).tenant === ben, "Ben orders his own");
  await no("NotCore", ann, W, "ended", [k], "someone else ends a website");
  const b0 = await get(W, "owed", [C, ben]); await call(admin, R, "setBlocked", [k, true]);
  ok(!(await site("koop")).on && (await get(W, "owed", [C, ben])) - b0 === 7n * U, "blocked before the page was online: the order is over, everything goes back");
  await no("SiteOff", server, W, "publish", [k, HASH], "a page on a blocked name");
  await no("IsBlocked", ben, W, "start", [k, false, "", 7n * U, C], "ordering on a blocked name", SET);
  await call(admin, W, "setPaused", [true]); await rent(cas, "later");
  await no("Paused", cas, W, "start", [node("later"), false, "", 7n * U, C], "ordering while paused", SET);
  await call(admin, W, "setPaused", [false]);
  const W2 = await deploy("NameWeb", [R, [C, C2], server, webTimes, WEB, 0n]), WX = await deploy("NameWeb", [L, [C, C2], server, webTimes, WEB, 0n]);
  await no("BadValue", admin, R, "proposeWeb", [WX], "a website contract that listens to someone else");
  await call(admin, R, "proposeWeb", [W2]); await no("TooEarly", admin, R, "applyWeb", [], "a new website contract at once");
  t += T[6]; await call(admin, R, "applyWeb"); await no("NotWeb", W, R, "setWebsite", [k, HASH], "the old website contract");
  await call(cas, W2, "start", [node("later"), false, "", 7n * U, C].map((x) => x), 0n).catch(async (e) => ok(e.message === "NotPaid", "the new contract needs its own permission"));
  await call(cas, C, "approve", [W2, MAX]); await call(cas, W2, "start", [node("later"), false, "", 7n * U, C]);
  await call(server, W2, "publish", [node("later"), HASH]); ok((await hashOf("later")) === HASH, "the new website contract works, without a storage fee");
});

await part("owner, abuse, new link, closing", async () => {
  await setup();
  await call(admin, R, "transferOwnership", [cas]); ok(V.isAddressEqual(await get(R, "owner"), cas), "before the first name the ownership goes over at once");
  await call(cas, R, "transferOwnership", [admin]);
  await rent(ann, "een"); await rent(ben, "twee"); const n = node("een");
  await call(ann, R, "setContenthash", [n, HASH]);
  await no("NotOwner", mgr, R, "setBlocked", [n, true], "a manager blocks a name");
  await no("NotOwner", mgr, R, "setRates", [RATE], "a manager changes the prices");
  await call(admin, R, "setBlocked", [n, true]);
  ok((await hashOf("een")) === "0x" && (await info("een")).lease.tenant === ann, "blocked: website off, lease stays");
  await no("IsBlocked", ann, R, "setContenthash", [n, HASH], "changing a blocked name");
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C, ...ANY], 10n * E);
  await no("IsBlocked", ann, R, "acceptOffer", [0n], "selling a blocked name");
  await call(admin, R, "setBlocked", [n, false]); ok((await goesTo("een")) === ann, "unblocked: payments go to the tenant again"); await call(ann, R, "setContenthash", [n, HASH]);
  await no("BadValue", admin, R, "setTiers", [[{ upTo: V.maxUint128, bps: 2501 }]], "a service fee above 25%");
  await no("BadValue", admin, R, "setRates", [{ month: 0n, year: 1n }], "a rent of zero");
  const L2 = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]), LX = await deploy("NameLink", [ann, TLD, [D, D, D, D, D, D]]);
  await no("BadValue", admin, R, "proposeLink", [LX], "a link that listens to someone else");
  await no("NotOwner", ann, R, "proposeLink", [L2], "a stranger proposes a link");
  await call(admin, R, "proposeLink", [L2]);
  t += T[6] - 1; await no("TooEarly", admin, R, "applyLink", [], "a new link before the 7 days are over");
  await no("NotTenant", any, R, "moveNames", [[n]], "a stranger moves a name");
  await no("BadValue", admin, R, "moveNames", [[n]], "moving names before that");
  t += 1; await call(admin, R, "applyLink"); await call(admin, D, "set", [10n * E, 1n * E, false]);
  await call(admin, R, "moveNames", [[n, node("twee")]], 2n * E);
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(n)]), L2), "the names moved, also with a transfer fee of dotNS");
  ok((await goesTo("een")) === ann, "and payments still go to the tenant");
  await call(ann, R, "setContenthash", [n, HASH]); ok((await hashOf("een")) === HASH, "the tenant works on without a new permission");
  t += T[0]; ok((await call(any, R, "collect", [n])).names.includes("Collected"), "and the rent goes on");
  await commit(cas, "drie", ZERO, L2); await call(cas, R, "rentNew", rentArgs("drie"), 10n * E);
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(node("drie"))]), L2), "new names go to the new link");
  await no("NotClosed", ann, R, "takeName", [n], "a tenant takes the name while the service runs", 1n * E);
  await call(admin, R, "close"); await call(ann, R, "takeName", [n], 1n * E);
  ok(V.isAddressEqual(await get(D, "ownerOf", [BigInt(n)]), ann), "the service stopped: the tenant takes the name along");
  await call(admin, R, "transferOwnership", [dan]); await no("NotOwner", ann, R, "acceptOwnership", [], "someone else accepts the ownership");
  await call(dan, R, "acceptOwnership"); ok(V.isAddressEqual(await get(R, "owner"), dan), "ownership in two steps");
  ok((await get(R, "list", [0n, 2n])).length === 2 && (await get(R, "list", [2n, 9n])).length === 1 && (await get(R, "list", [9n, 9n])).length === 0, "the list in parts");
});

await part("nasty bidders", async () => {
  await setup();
  await freed("doel"); const n = node("doel");
  const X = await deploy("RentMockBidder", [R]);
  await call(ann, C, "mint", [X, 100n * U]); await call(ann, X, "go", [C, enc("approve", [R, MAX])]);
  await call(ann, X, "go", [R, enc("bid", [n, false, 24n * U, 3n * U, C])], 10n * E);
  await call(ben, R, "bid", [n, false, 26n * U, 3n * U, C], 10n * E);
  ok((await info("doel")).bid.bidder === ben, "a bidder that refuses coins cannot stop the next bid");
  await no("NotPaid", ann, X, "go", [R, enc("withdraw", [NATIVE])], "it cannot withdraw while it refuses coins");
  await call(ann, X, "set", [true, enc("withdraw", [NATIVE])]);
  await call(ann, X, "go", [R, enc("withdraw", [NATIVE])]);
  await call(ann, X, "go", [R, enc("withdraw", [C])]);
  ok(!(await get(X, "againWorked")) && (await usd(X)) === 100n * U && (await coins(X)) === 10n * E, "withdrawing again while being paid does not work");
  ok((await usd(R)) === 29n * U && (await coins(R)) === 10n * E, "the money of Ben is untouched");
});

await part("dotUSD next to USDC", async () => {
  await setup();
  const mint = (a, n) => call(ann, C2, "mint", [a, n * U]), d = (a) => get(C2, "balanceOf", [a]);
  await mint(ann, 100n); await mint(ben, 200n); await mint(dan, 200n);
  await commit(ann, "munt"); const n = node("munt"), u0 = await usd(ann);
  await no("BadCoin", ann, R, "rentNew", rentArgs("munt", false, 24n * U, D), "renting with some other coin", 10n * E);
  await call(ann, R, "rentNew", rentArgs("munt", false, 24n * U, C2), 10n * E);
  ok((await d(ann)) === 97n * U && (await usd(ann)) === u0 && (await d(fees)) === 3n * U, "the first month in dotUSD, USDC untouched");
  t += T[0]; await call(any, R, "collect", [n]); ok((await d(ann)) === 94n * U, "the second month in dotUSD too");
  await no("BadCoin", ann, R, "setPlan", [n, false, false, NATIVE], "switching to no coin");
  await call(ann, R, "setPlan", [n, false, false, C]); t += T[0]; await call(any, R, "collect", [n]);
  ok((await d(ann)) === 94n * U && u0 - (await usd(ann)) === 3n * U, "switched: the third month in USDC");
  await call(ann, R, "setPlan", [n, false, false, C2]); await call(ann, C2, "burn", [ann]); t += T[0];
  ok((await call(any, R, "collect", [n])).names.includes("Missed") && u0 - (await usd(ann)) === 3n * U, "no dotUSD: a notice; the USDC of the tenant is never taken instead");
  await mint(ann, 100n); await call(any, R, "collect", [n]);
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C2, ...ANY], 10n * E);
  await no("BadCoin", ben, R, "makeOffer", [n, 100n * U, false, t + DAY, D, ...ANY], "an offer in some other coin", 10n * E);
  const a0 = await d(ann); await call(ann, R, "acceptOffer", [0n]);
  ok((await d(ann)) - a0 === 100n * U && (await d(ben)) === 95n * U && (await info("munt")).lease.coin === V.getAddress(C2), "an offer in dotUSD: paid in dotUSD, and the rent goes on in dotUSD");
  await call(ben, W, "start", [n, false, "", 7n * U, C2], SET); ok((await d(W)) === 7n * U && (await usd(W)) === 0n, "a website in dotUSD");
  await call(ben, W, "setPlan", [n, false, false, C]); await call(server, W, "cancel", [n]);
  ok((await get(W, "owed", [C2, ben])) === 7n * U && (await get(W, "owed", [C, ben])) === 0n, "refused after switching: back in the coin that was paid");
  await no("Nothing", ben, W, "withdraw", [C], "taking back the other coin"); await call(ben, W, "withdraw", [C2]); await call(ben, W, "withdraw", [NATIVE]);
  await no("BadCoin", ben, W, "start", [n, false, "", 7n * U, D], "a website in some other coin", SET);
  await call(ben, W, "start", [n, false, "", 7n * U, C2], SET); await call(server, W, "publish", [n, HASH]);
  const f0 = await d(fees); t = (await site("munt")).paidUntil; await call(any, W, "collect", [n]); ok((await d(fees)) - f0 === 7n * U, "the next month of the website in dotUSD");
  await freed("veil"); const v = node("veil"), w0 = await usd(ben), x0 = await d(dan);
  await call(ben, R, "bid", [v, false, 24n * U, 3n * U, C], 10n * E);
  await no("BidTooLow", dan, R, "bid", [v, false, 24n * U, 3n * U, C2], "the same amount in the other coin", 10n * E);
  await call(dan, R, "bid", [v, false, 30n * U, 3n * U, C2], 10n * E);
  await back(ben, R); ok((await usd(ben)) === w0, "outbid in the other coin: USDC back in full");
  const f1 = await d(fees); t += T[3]; await call(any, R, "settle", [v]);
  ok((await d(fees)) - f1 === 33n * U && x0 - (await d(dan)) === 33n * U && (await info("veil")).lease.coin === V.getAddress(C2), "the winner paid in dotUSD and rents in dotUSD");
  ok((await d(R)) === 0n && (await usd(R)) === 0n && (await d(W)) === 0n, "nothing stays behind in either coin");
});

await part("subnames", async () => {
  await setup(true);
  await rent(ann, "winkel", true); const n = node("winkel"), sub = (x) => V.keccak256(V.concat([n, V.keccak256(V.toHex(x))]));
  const shows = (x) => get(D, "contenthash", [sub(x)]), pays = (x) => get(D, "addressOf", [sub(x)]), subs = async () => (await get(L, "subsOf", [n])).map((x) => x.label + (BigInt(x.by) ? "*" : "")).sort().join();
  const g = await call(ann, L, "setSub", [n, "winkel", "shop", HASH]); console.log("gas new subname", g.gas);
  ok((await shows("shop")) === HASH && V.isAddressEqual(await get(D, "subOwner", [sub("shop")]), L), "the tenant makes shop.winkel; it belongs to our contract");
  ok((await pays("shop")) === ann, "payments to the subname go to the tenant, not to our contract");
  await no("NotTenant", ben, L, "setSub", [n, "winkel", "shop", HASH2], "someone else changes a subname");
  await no("NotTenant", ben, L, "setSub", [node("vrij"), "vrij", "shop", HASH2], "a subname on a name nobody rents");
  await no("Error(wrong parent", ann, L, "setSub", [n, "anders", "x", HASH], "a wrong name above it");
  await no("NoSuchSub", ann, L, "setSub", [n, "winkel", "niets", "0x"], "removing one that is not there");
  await call(ann, R, "setAddress", [n, cas]); ok((await pays("shop")) === cas, "another wallet for payments counts for the subnames too");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET);
  await no("NotPublisher", ann, W, "publishSub", [n, "winkel", "menu", HASH], "the tenant publishes as the server");
  await call(server, W, "publish", [n, HASH]); for (const x of ["menu", "contact"]) await call(server, W, "publishSub", [n, "winkel", x, HASH2]);
  await call(ann, L, "clearWebSubs", [n]);
  ok((await shows("menu")) === HASH2 && (await subs()) === "contact*,menu*,shop", "the website has two subnames of its own, and nobody else can clear them");
  await call(server, W, "publishSub", [n, "winkel", "contact", "0x"]); ok((await shows("contact")) === "0x" && (await subs()) === "menu*,shop", "one page less: that subname is empty");
  await call(ann, W, "setPlan", [n, false, true, C]); t = (await site("winkel")).paidUntil; await call(any, W, "collect", [n]);
  ok((await shows("menu")) === "0x" && (await shows("shop")) === HASH && (await subs()) === "shop", "the website ends: its subnames go, the one of the tenant stays");
  await no("SiteOff", server, W, "publishSub", [n, "winkel", "menu", HASH], "the server publishes a subname without a website");
  for (let i = 1; i < 6; i++) await call(ann, L, "setSub", [n, "winkel", "s" + i, HASH]);
  await no("TooManySubs", ann, L, "setSub", [n, "winkel", "s6", HASH], "a 7th subname");
  await no("TooLong", ann, L, "setSub", [n, "winkel", "s1", "0x" + "00".repeat(129)], "a subname with a link that is too long");
  for (let k = 0; k < 12; k++) await call(ann, R, "setText", [n, "k" + k, "v".repeat(500)]);
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C, ...ANY], 10n * E);
  const a = await call(ann, R, "acceptOffer", [0n]); console.log("gas takeover with 6 subnames and 12 texts", a.gas);
  ok((await shows("shop")) === "0x" && (await shows("s5")) === "0x" && (await pays("s5")) === NATIVE && (await subs()) === "", "another tenant: every subname is empty");
  await no("NotTenant", ann, L, "setSub", [n, "winkel", "shop", HASH], "the old tenant sets a subname");
  await call(ben, L, "setSub", [n, "winkel", "shop", HASH2]); ok((await pays("shop")) === ben, "the new tenant starts afresh");
  await call(admin, R, "setBlocked", [n, true]); ok((await shows("shop")) === "0x", "blocked: the subnames are off too");
  await no("IsBlocked", ben, L, "setSub", [n, "winkel", "shop", HASH], "a subname on a blocked name");
});

await part("short names: granted or brought in", async () => {
  await setup();
  const n = node("abc");
  await no("NotFree", mgr, R, "adopt", ["abc", 0n, 0n, 0n], "bringing in a name we do not hold");
  await call(admin, D, "grant", ["abc", L]);
  await no("NotManager", ann, R, "adopt", ["abc", 0n, 0n, 0n], "a stranger brings in a name");
  await no("BadValue", mgr, R, "adopt", ["abc", 23n * U, 0n, 0n], "an own price below 24");
  ok((await call(mgr, R, "adopt", ["abc", 250n * U, 0n, 120n * U])).names.includes("CameFree"), "a granted short name comes into the service");
  await no("Taken", mgr, R, "adopt", ["abc", 0n, 0n, 0n], "twice");
  await no("Taken", ann, R, "rentNew", rentArgs("abc"), "renting it round the bidding", 10n * E);
  await no("OnlyBids", ann, R, "rentAgain", [n, true, 999n * U, C], "renting before the bidding is over", 10n * E);
  await no("BidTooLow", ann, R, "bid", [n, true, 249n * U, 120n * U, C], "a bid below its own price", 10n * E);
  await call(ann, R, "bid", [n, true, 250n * U, 120n * U, C], 10n * E); t += T[3]; await call(any, R, "settle", [n]);
  ok((await info("abc")).lease.tenant === ann && (await usd(ann)) === 630n * U && (await goesTo("abc")) === ann, "Ann wins abc for 250 and pays 120 a year");
  await no("Taken", mgr, R, "adopt", ["abc", 0n, 0n, 0n], "bringing in a rented name");
  await call(admin, D, "grant", ["eigen", dan]); await call(dan, D, "setContenthash", [node("eigen"), HASH]); await call(dan, D, "transferFrom", [dan, L, BigInt(node("eigen"))]);
  await call(mgr, R, "adopt", ["eigen", 0n, 0n, 0n]); ok((await hashOf("eigen")) === "0x" && (await get(R, "count")) === 2n, "a name somebody sent to us: emptied, and up for bids");
  t += T[3]; await call(cas, R, "rentAgain", [node("eigen"), false, 3n * U, C], 10n * E); ok((await info("eigen")).lease.tenant === cas, "no bids: for rent at the normal price");
  await call(admin, D, "grant", ["uit", L]); await call(mgr, R, "adopt", ["uit", 0n, 0n, 0n]); t += T[3]; await call(admin, R, "takeOut", [node("uit"), dan]);
  await call(dan, D, "transferFrom", [dan, L, BigInt(node("uit"))]); await call(mgr, R, "adopt", ["uit", 0n, 0n, 0n]);
  ok((await get(R, "count")) === 3n && (await info("uit")).freed.at === t, "taken out and brought in again: still once in the list");
});

// ---------- the fourth audit round (1 January 2027): each part shows what went wrong before, and that it no longer does ----------
const sig = (s) => V.toFunctionSelector(s), refuse = (all, only = "0x00000000", on = false) => call(admin, D, "refuse", [all, only, on]);
const SETHASH = sig("function setContenthash(bytes32,bytes)"), SETADDR = sig("function setAddress(bytes32,address)"), SETTEXT = sig("function setText(bytes32,string,string)");
const subnode = (n, x) => V.keccak256(V.concat([n, V.keccak256(V.toHex(x))]));

await part("audit 4: a stranger sends step 2 to dotNS first", async () => {
  await setup(); const n = node("snel"), s = await get(R, "secretFor", [ann, ZERO]);
  await commit(ann, "snel");
  await call(ben, D, "register", [{ label: "snel", owner: L, secret: s, reserved: false, maxPrice: 10n * E, pricingVersion: 1n }], 10n * E);
  const c0 = await coins(ann); await no("Error(no commitment", ben, R, "rentNew", rentArgs("snel"), "the stranger rents it with that", 10n * E);
  await call(ann, R, "rentNew", rentArgs("snel"), 10n * E);
  ok((await info("snel")).lease.tenant === ann && (await coins(ann)) === c0 && (await goesTo("snel")) === ann, "Ann still gets her name, and the deposit that the stranger paid comes back to her");
  await commit(ann, "voor", ZERO, L, true); await commit(ben, "zelf", ZERO, L, true);
  const sb = await get(R, "secretFor", [ben, ZERO]), cb = V.keccak256(V.encodeAbiParameters(V.parseAbiParameters("string,address,bytes32,bool,uint256,uint256"), ["zelf", L, sb, false, 10n * E, 1n]));
  await call(ben, L, "commit", [cb]); await call(ben, R, "rentNew", rentArgs("zelf"), 10n * E);
  ok((await info("zelf")).lease.tenant === ben, "step 1 that somebody already sent to dotNS does not hold up the tenant");
  await call(ann, R, "rentNew", rentArgs("voor"), 10n * E); ok((await info("voor")).lease.tenant === ann, "step 1 straight at dotNS still works");
  await call(admin, D, "grant", ["wacht", L]); await commit(cas, "wacht");
  await no("Error(taken", cas, R, "rentNew", rentArgs("wacht"), "renting a name we hold, past the bidding", 10n * E);
});

await part("audit 4: dotNS refuses", async () => {
  await setup(); await rent(ann, "vast", true); const n = node("vast");
  await call(ann, R, "setText", [n, "url", "x"]); await call(ann, R, "setContenthash", [n, HASH]); await call(ann, L, "setSub", [n, "vast", "shop", HASH]);
  await refuse(true); t += T[1]; await call(ann, R, "setPlan", [n, true, true, C]);
  ok((await call(any, R, "collect", [n])).names.includes("CameFree") && (await info("vast")).freed.at === t, "a lease ends, also when dotNS refuses everything");
  ok(!(await get(L, "clean", [n])), "and we know that something is still on the name");
  await call(ben, R, "bid", [n, false, 24n * U, 3n * U, C], 10n * E); const s = t; t += T[3];
  await no("NotClean", any, R, "settle", [n], "handing over a name with the things of Ann on it");
  await no("TooEarly", ben, R, "withdrawBid", [n], "the winner steps back at once");
  await no("NoBid", cas, R, "withdrawBid", [n], "someone else takes the bid back");
  t += T[4]; const u0 = await usd(ben), c0 = await coins(ben); await call(ben, R, "withdrawBid", [n]); await back(ben, R);
  ok((await usd(ben)) - u0 === 27n * U && (await coins(ben)) - c0 === 10n * E, "not handed over 7 days after the end: the winner takes everything back");
  await no("NotClean", cas, R, "rentAgain", [n, false, 9n * U, C], "renting it while dotNS refuses", 10n * E);
  await refuse(false); await call(any, L, "wipeAgain", [n]);
  ok((await get(L, "clean", [n])) && (await hashOf("vast")) === "0x" && (await get(D, "text", [n, "url"])) === "" && (await get(D, "contenthash", [subnode(n, "shop")])) === "0x", "dotNS works again: anybody can empty the name");
  await no("InUse", any, L, "wipeAgain", [n], "emptying an empty name");
  await call(cas, R, "rentAgain", [n, false, 9n * U, C], 10n * E); await no("InUse", any, L, "wipeAgain", [n], "a stranger empties a rented name");
  // one function refuses
  await call(cas, R, "setText", [n, "a", "1"]); await refuse(false, SETTEXT, true); t += T[0]; await call(cas, R, "setPlan", [n, false, true, C]); await call(any, R, "collect", [n]);
  ok((await get(L, "keysOf", [n])).join() === "a" && (await goesTo("vast")) === NATIVE, "only texts refused: the rest is gone, the text stays on the list");
  await refuse(false, SETTEXT, false); t += T[3]; await call(dan, R, "rentAgain", [n, false, 9n * U, C], 10n * E);
  ok((await get(D, "text", [n, "a"])) === "" && (await info("vast")).lease.tenant === dan, "the next tenant gets it empty, without an extra step");
  await call(ben, R, "makeOffer", [n, 50n * U, false, t + DAY, C, ...ANY], 10n * E); await call(dan, R, "setText", [n, "b", "1"]); await refuse(false, SETTEXT, true);
  await no("NotClean", dan, R, "acceptOffer", [0n], "a takeover that leaves something on the name"); await refuse(false, SETTEXT, false);
  await call(dan, R, "acceptOffer", [0n]); ok((await info("vast")).lease.tenant === ben, "and later it goes through");
});

await part("audit 4: dotNS takes something away", async () => {
  await setup(); await rent(ann, "kwijt", true); const n = node("kwijt");
  await call(ann, L, "setSub", [n, "kwijt", "a", HASH]); await call(ann, L, "setSub", [n, "kwijt", "b", HASH]);
  await call(admin, D, "revoke", [subnode(n, "a")]); await call(ann, R, "setAddress", [n, cas]);
  ok((await get(D, "addressOf", [subnode(n, "b")])) === cas, "one lost subname does not hold up the rest");
  await call(ben, R, "makeOffer", [n, 50n * U, true, t + DAY, C, ...ANY], 10n * E); await call(ann, R, "acceptOffer", [0n]);
  ok((await get(L, "subsOf", [n])).length === 0 && (await info("kwijt")).lease.tenant === ben, "nor a takeover");
  await call(admin, D, "revoke", [n]); t = (await info("kwijt")).lease.paidUntil; const u0 = await usd(ben);
  await no("NotHeld", any, R, "collect", [n], "rent for a name we no longer hold"); t += T[2];
  const r = await call(any, R, "collect", [n]), i = await info("kwijt");
  ok(r.names.includes("CameFree") && i.lease.tenant === NATIVE && i.freed.at === 0 && (await usd(ben)) === u0, "the lease ends without rent and without bidding on a name that is not there");
  await rent(cas, "kwijt"); ok((await info("kwijt")).lease.tenant === cas && (await get(R, "count")) === 1n, "free at dotNS again: it can be rented like a new name");
  await freed("heen"); const h = node("heen"); await call(admin, D, "revoke", [h]); t += T[3]; const c0 = await coins(admin);
  await call(admin, R, "takeOut", [h, admin], 5n); ok((await info("heen")).freed.at === 0 && (await coins(admin)) === c0, "a lost name can be forgotten; a fee sent along comes back");
});

await part("audit 4: the income account cannot be paid", async () => {
  await setup(); await rent(ann, "inning"); const n = node("inning");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(admin, C, "freeze", [fees, true]);
  t += T[0]; const u0 = await usd(ann);
  ok((await call(any, R, "collect", [n])).names.includes("Collected") && u0 - (await usd(ann)) === 3n * U, "frozen income account: the tenant pays and keeps the name");
  await call(ann, W, "cancel", [n]); await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]);
  ok((await site("inning")).live && (await get(R, "owed", [C, NATIVE])) === 3n * U && (await get(W, "owed", [C, NATIVE])) === 7n * U, "a website goes online; the income waits");
  await rent(ben, "tweede"); await call(ben, R, "makeOffer", [n, 1000n * U - 100n * U, false, t + DAY, C, ...ANY], 10n * E); await call(ann, R, "acceptOffer", [0n]);
  ok((await info("inning")).lease.tenant === ben, "renting and taking over go on");
  await call(admin, C, "freeze", [fees, false]); const f0 = await usd(fees); await call(any, R, "payOut", [C]); await call(any, W, "payOut", [C]);
  ok((await usd(fees)) - f0 === 58n * U && (await usd(R)) === 0n && (await get(R, "owed", [C, NATIVE])) === 0n, "afterwards anybody can send it on, all of it");
  await call(any, R, "payOut", [C]); ok((await usd(fees)) - f0 === 58n * U, "a second time changes nothing");
  await call(admin, R, "setAccounts", [D, NATIVE]); await freed("leeg"); t += T[3]; await call(cas, R, "rentAgain", [node("leeg"), false, 3n * U, C], 10n * E);
  ok((await get(R, "owed", [NATIVE, NATIVE])) === 10n * E, "an income account that refuses coins does not stop a tenant either");
  await call(admin, R, "setAccounts", [fees, NATIVE]); const g0 = await coins(fees); await call(any, R, "payOut", [NATIVE]); ok((await coins(fees)) - g0 === 10n * E, "and that is sent on too");
});

await part("audit 4: the daily job stood still", async () => {
  await setup(); await rent(ann, "stil"); await rent(ben, "arm"); const n = node("stil"), m = node("arm");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]);
  const u0 = await usd(ann); t += 5 * T[0]; await call(any, R, "collect", [n]); await call(any, W, "collect", [n]);
  ok(u0 - (await usd(ann)) === 10n * U && (await info("stil")).lease.paidUntil === t - T[2] + T[0], "five months still: Ann pays one month of each, no backlog");
  await no("NotDue", any, W, "collect", [n], "more months of the website"); 
  await call(ben, C, "burn", [ben]);
  ok((await call(any, R, "collect", [m])).names.includes("Missed") && (await info("arm")).lease.tenant === ben, "Ben had no money just then: he gets the full time to top up, not an end at once");
  t += T[2] - 1; await call(ben, C, "mint", [ben, 3n * U]); await call(any, R, "collect", [m]); ok((await info("arm")).lease.missedAt === 0, "topped up in time: that time is over");
});

await part("audit 4: blocked name", async () => {
  await setup(); await rent(ann, "dicht"); const n = node("dicht");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]); await call(server, W, "publishSub", [n, "dicht", "shop", HASH]);
  await call(admin, R, "setBlocked", [n, true]);
  ok(!(await site("dicht")).on && (await hashOf("dicht")) === "0x" && (await get(D, "contenthash", [subnode(n, "shop")])) === "0x", "blocked: the website is over and off the name");
  const u0 = await usd(ann); t += T[0]; await no("NotDue", any, W, "collect", [n], "the website costs something more"); await call(any, R, "collect", [n]);
  ok(u0 - (await usd(ann)) === 3n * U && (await info("dicht")).lease.tenant === ann, "the rent of the name goes on");
  await call(ann, R, "setPlan", [n, false, true, C]); t += T[0]; await call(any, R, "collect", [n]); ok((await info("dicht")).lease.tenant === NATIVE && !(await info("dicht")).lease.blocked, "until the tenant stops");
  await rent(ben, "vies"); const v = node("vies"); await call(ben, R, "setContenthash", [v, HASH]); await refuse(true); await call(admin, R, "setBlocked", [v, true]); await refuse(false);
  ok((await hashOf("vies")) === HASH, "(dotNS refused to empty it)"); await call(admin, R, "setBlocked", [v, true]); ok((await hashOf("vies")) === "0x", "the owner can do it again when dotNS works");
  const L2 = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]); await call(admin, R, "proposeLink", [L2]); t += T[6]; await call(admin, R, "applyLink"); await call(ben, R, "moveNames", [[v]]);
  ok((await goesTo("vies")) === NATIVE, "moving a blocked name does not switch it on again");
  await call(admin, R, "close"); await call(ben, R, "takeName", [v]); ok(!(await info("vies")).lease.blocked && V.isAddressEqual(await get(D, "ownerOf", [BigInt(v)]), ben), "the service closes: also this tenant takes the name along");
});

await part("audit 4: an older website service", async () => {
  await setup(); await rent(ann, "oud", true); await rent(ben, "open", true); await rent(cas, "nog", true); const n = node("oud"), o = node("open"), g = node("nog");
  for (const [w, x] of [[ann, n], [cas, g]]) { await call(w, W, "start", [x, false, "", 7n * U, C], SET); await call(server, W, "publish", [x, HASH]); }
  await call(server, W, "publishSub", [n, "oud", "shop", HASH]); await call(ben, W, "start", [o, false, "", 7n * U, C], SET);
  const W2 = await deploy("NameWeb", [R, [C, C2], server, webTimes, WEB, 0n]); await call(admin, R, "proposeWeb", [W2]); t += T[6] - 3600; 
  await no("TooEarly", ben, W, "cancel", [o], "cancelling an order at once"); t += 3600; await call(admin, R, "applyWeb");
  await no("Paused", ben, W, "start", [o, false, "", 7n * U, C], "ordering at the older service", SET);
  await call(server, W, "cancel", [o]); ok((await get(W, "owed", [C, ben])) === 7n * U, "an open order goes back");
  await no("NotWeb", server, W, "publish", [n, HASH2], "the older service puts up a page");
  t = (await site("oud")).paidUntil; const u0 = await usd(ann); await call(any, W, "collect", [n]);
  ok((await usd(ann)) === u0 && (await hashOf("oud")) === "0x" && (await get(D, "contenthash", [subnode(n, "shop")])) === "0x" && !(await site("oud")).on, "the paid period is over: no more money, page and subnames off the name");
  await call(cas, C, "approve", [W2, MAX]); await call(cas, W2, "start", [g, false, "", 7n * U, C]); await call(server, W2, "publish", [g, HASH2]);
  await call(any, W, "collect", [g]); ok((await hashOf("nog")) === HASH2 && (await get(R, "pageBy", [g])) === V.getAddress(W2), "what the new service put up stays when the older one ends");
  await rent(dan, "los"); const l = node("los"); await call(dan, C, "approve", [W2, MAX]); await call(dan, W2, "start", [l, false, "", 7n * U, C]); await call(server, W2, "publish", [l, HASH]);
  const W3 = await deploy("NameWeb", [R, [C, C2], server, webTimes, WEB, 0n]); await call(admin, R, "proposeWeb", [W3]); t += T[6]; await call(admin, R, "applyWeb");
  await call(dan, R, "setPlan", [l, false, true, C]); t = (await info("los")).lease.paidUntil; await call(any, R, "collect", [l]); ok(!(await get(W2, "siteOf", [l])).on && (await hashOf("los")) === "0x", "a lease that ends also ends a website of the older service");
});

await part("audit 4: page off the name when dotNS refuses", async () => {
  await setup(); await rent(ann, "haper", true); const n = node("haper");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]); await call(server, W, "publishSub", [n, "haper", "shop", HASH]); await call(ann, W, "setPlan", [n, false, true, C]);
  t += T[0]; await refuse(true); await call(any, W, "collect", [n]); ok(!(await site("haper")).on && (await hashOf("haper")) === HASH, "the website ends, also when dotNS refuses");
  await refuse(false); await call(any, W, "tidy", [n]); ok((await hashOf("haper")) === "0x" && (await get(L, "subsOf", [n])).length === 0, "anybody can take the page off afterwards");
  await call(ann, R, "setContenthash", [n, HASH2]); await call(ann, L, "setSub", [n, "haper", "eigen", HASH2]); await call(any, W, "tidy", [n]);
  ok((await hashOf("haper")) === HASH2 && (await get(L, "subsOf", [n])).length === 1, "what the tenant set since then stays");
  await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]); await call(server, W, "publishSub", [n, "haper", "shop", HASH]);
  await no("SiteOn", any, W, "tidy", [n], "a stranger takes a running page off"); await no("SiteOn", any, W, "close", [n], "a stranger closes a running website");
  await no("NotYours", server, W, "publishSub", [n, "haper", "eigen", HASH], "the service takes over a subname of the tenant"); await no("NotYours", ann, L, "setSub", [n, "haper", "shop", HASH2], "the tenant takes over one of the service");
  await call(ann, W, "setPlan", [n, false, true, C]); t += T[0]; await refuse(false, SETADDR, true); await call(any, W, "collect", [n]); await refuse(false, SETADDR, false);
  ok((await get(L, "subsOf", [n])).length === 2 && (await hashOf("haper")) === "0x", "the page is off, one subname was refused"); await call(any, W, "tidy", [n]); ok((await get(L, "subsOf", [n])).map((x) => x.label).join() === "eigen", "that one can go later too");
});

await part("audit 4: limits of an offer", async () => {
  await setup(); await rent(ann, "bod"); const n = node("bod"), end = (await info("bod")).lease.paidUntil;
  await no("PriceChanged(5000000)", ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C, 5n * U - 1n, 3n * U, 0], "a service fee above what the bidder saw", 10n * E);
  await no("PriceChanged(3000000)", ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C, 5n * U, 3n * U - 1n, 0], "a rent above what the bidder saw", 10n * E);
  await call(ben, R, "makeOffer", [n, 100n * U, false, end, C, 5n * U, 3n * U, 20 * DAY], 10n * E);
  t = end - 20 * DAY + 1; await no("TimeTooShort", ann, R, "acceptOffer", [0n], "accepting when hardly any paid time is left");
  t -= 1; await call(ann, R, "acceptOffer", [0n]); ok((await info("bod")).lease.tenant === ben, "with the time the bidder asked for it goes through");
});

await part("audit 4: a second storage price", async () => {
  await setup(); await rent(ann, "opslag", true); const n = node("opslag"); await call(ann, W, "start", [n, false, "", 7n * U, C], SET); await call(server, W, "publish", [n, HASH]);
  await rent(ben, "grens", true); const g = node("grens"); await call(ben, W, "start", [g, false, "", 7n * U, C], SET); t += 1; await call(server, W, "publish", [g, HASH]);
  const t0 = t; await call(admin, W, "proposeStorageRates", [{ month: 1n * U, year: 10n * U }, "a"]); t = t0 + 31 * DAY; await call(any, W, "collect", [g]); ok((await site("grens")).paid === 8n * U, "a period that begins at the very second the price starts: the new price"); await call(any, W, "collect", [n]);
  ok((await site("opslag")).paid === 7n * U, "a period that began one second before the new price: the old one"); 
  await call(admin, W, "proposeStorageRates", [{ month: 90n * U, year: 900n * U }, "b"]);
  ok((await get(W, "storageRates"))[0] === 1n * U && (await get(W, "nextStorageRates"))[0] === 90n * U && (await get(W, "nextStorageAt")) === t + 30 * DAY, "a second proposal leaves the price of today as it is");
  const due = (await site("opslag")).paidUntil; t = due + 3 * DAY; await call(any, W, "collect", [n]); ok((await site("opslag")).paid === 8n * U, "a job that runs late takes the price of the day the period began, not the new one");
  await call(admin, W, "proposeStorageRates", [{ month: 2n * U, year: 20n * U }, "c"]); await call(admin, W, "proposeStorageRates", [{ month: 3n * U, year: 30n * U }, "d"]);
  ok((await get(W, "nextStorageRates"))[0] === 3n * U && (await get(W, "storageRates"))[0] === 90n * U, "a correction replaces the one that did not start yet");
});

await part("audit 4: settings", async () => {
  await setup(); const args = (o = {}) => [o.owner ?? admin, o.fees ?? fees, o.coins ?? [C, C2], { ...times, ...o.times }, RATE, TIERS];
  for (const [o, w] of [[{ coins: [C, C] }, "the same coin twice"], [{ times: { review: 0 } }, "no time to review"], [{ times: { linkDelay: 0 } }, "no time before a new link"], [{ fees: NATIVE }, "no income account"]])
    await deploy("NameRent", args(o)).then(() => ok(false, `${w}: was NOT refused`), (e) => ok(e.message === "BadValue", `${w}: refused`));
  await deploy("NameWeb", [R, [C, C2], NATIVE, webTimes, WEB, SET]).then(() => ok(false, "no publisher: was NOT refused"), (e) => ok(e.message === "BadValue", "no publisher: refused"));
  await no("BadValue", admin, W, "setPublisher", [NATIVE], "the publisher is nobody");
  const M = V.maxUint128; for (const [x, w] of [[[], "no scale"], [[{ upTo: 0n, bps: 500 }, { upTo: M, bps: 1 }], "a first part of nothing"], [[{ upTo: 9n, bps: 100 }, { upTo: M, bps: 200 }], "a scale that goes up"], [[{ upTo: 9n, bps: 100 }, { upTo: 9n, bps: 50 }, { upTo: M, bps: 1 }], "two parts with the same end"], [[{ upTo: 9n, bps: 100 }], "a scale that ends"]]) await no("BadValue", admin, R, "setTiers", [x], w);
  await call(admin, R, "setTiers", [[{ upTo: 100n * U, bps: 2000 }, { upTo: 200n * U, bps: 1000 }, { upTo: M, bps: 100 }]]); ok((await get(R, "tiers")).length === 3 && (await get(R, "feeFor", [300n * U])) === 31n * U, "a new scale replaces the old one: 20 + 10 + 1");
  ok((await call(admin, R, "setManager", [cas, true])).names.join() === "ManagerSet", "a new manager can be seen on the chain");
  await no("BadValue", admin, R, "moveNames", [[]], "moving nothing"); await rent(ann, "x1"); await rent(ben, "x2");
  const L2 = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]); await call(admin, R, "proposeLink", [L2]); ok((await get(R, "nextLink"))[0] === V.getAddress(L2) && (await get(R, "nextLink"))[1] === t + T[6], "an announced link can be seen, with its day");
  t += T[6]; await call(admin, R, "applyLink"); await no("TooEarly", admin, R, "applyLink", [], "the same change twice"); await call(admin, D, "set", [10n * E, 1n, false]);
  await no("BadValue", admin, R, "moveNames", [[node("x1"), node("x2")]], "a fee that cannot be shared out", 3n); await no("NotTenant", ann, R, "moveNames", [[node("x1"), node("x2")]], "a tenant moves the name of someone else", 2n);
  await call(ann, R, "moveNames", [[node("x1")]], 1n); ok(V.isAddressEqual(await get(R, "linkOf", [node("x1")]), L2) && V.isAddressEqual(await get(R, "linkOf", [node("x2")]), L), "a tenant moves the own name"); await no("BadValue", ann, R, "moveNames", [[node("x1")]], "moving it again", 1n);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
