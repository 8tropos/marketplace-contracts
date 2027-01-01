// Local tests of NameRent + NameLink + NameWeb with jumps in time. No network, no real keys.
// Usage: node test.mjs <rent-with-mocks.json>
import fs from "node:fs";
import { createVM } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { Common, Mainnet, Hardfork } from "@ethereumjs/common";
import { createAddressFromString as A, Account, hexToBytes, bytesToHex } from "@ethereumjs/util";
import * as V from "viem";

const art = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const abi = [...art.NameRent.abi, ...art.NameLink.abi, ...art.NameWeb.abi, ...art.RentMockUsdc.abi, ...art.RentMockDotns.abi, ...art.RentMockBidder.abi];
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
const deploy = async (name, args) => (await raw(admin, null, V.encodeDeployData({ abi: art[name].abi, bytecode: art[name].bytecode, args }))).at;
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

let R, L, W, D, C, C2;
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
const TIERS = [{ upTo: 1000n * U, bps: 500 }, { upTo: V.maxUint128, bps: 250 }];

async function setup(clear = false) {
  vm = await createVM({ common });
  t = 1_800_000_000;
  for (const a of [admin, fees, server, mgr, ann, ben, cas, dan, any]) await vm.stateManager.putAccount(A(a), new Account(0n, 1000n * E));
  C = await deploy("RentMockUsdc", []); C2 = await deploy("RentMockUsdc", []);
  D = await deploy("RentMockDotns", [TLD]);
  if (clear) await call(admin, D, "set", [10n * E, 0n, true]);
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
async function commit(who, label, secret = ZERO, link = L) {
  const s = await get(R, "secretFor", [who, secret]);
  await call(who, D, "commit", [V.keccak256(V.encodeAbiParameters(V.parseAbiParameters("string,address,bytes32,bool,uint256,uint256"), [label, link, s, false, 10n * E, 1n]))]);
}
const rentArgs = (label, yearly = false, max = 24n * U, coin = C) => [label, yearly, ZERO, 10n * E, 1n, ZERO, max, coin];
async function rent(who, label, yearly = false) { await commit(who, label); return call(who, R, "rentNew", rentArgs(label, yearly), 10n * E); }
/** Rent a name and let it come back: the tenant stops and the month passes. */
async function freed(label) { await rent(ann, label); await call(ann, R, "setPlan", [node(label), false, true, C]); t += T[0]; return call(any, R, "collect", [node(label)]); }

async function part(name, f) { console.log(`\n== ${name}`); try { await f(); } catch (e) { ok(false, `${name}: stopped: ${e.message}\n${e.stack?.split("\n")[2]}`); } }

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
  t = end + T[0] + T[2] - 1;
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
  ok(f.names.includes("CameFree") && (await get(D, "clears")) === 1n, "stopped: the lease ends at the paid date, `clear` is used where it exists");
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
  await no("BadValue", ann, R, "makeOffer", [n, 500n * U, false, t + DAY, C], "an offer to yourself", 10n * E);
  await no("WrongEntry", ben, R, "makeOffer", [n, 500n * U, false, t + DAY, C], "an offer without the entry amount");
  await call(ben, R, "makeOffer", [n, 500n * U, true, t + DAY, C], 10n * E);
  await call(cas, R, "makeOffer", [n, 300n * U, false, t + DAY, C], 10n * E);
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
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + DAY, C], 10n * E);
  t += DAY; await no("OfferGone", ben, R, "acceptOffer", [2n], "accepting an offer that ended");
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + 90 * DAY, C], 10n * E);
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
  t = t0 + 3 * T[0]; await call(any, W, "collect", [m]); ok((await usd(ann)) === 848n * U, "lower again: also only after the notice");
  t = t0 + 4 * T[0] + 20 * DAY; await call(any, W, "collect", [m]); ok((await usd(ann)) === 841n * U, "and then it goes down");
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
  await call(ben, R, "makeOffer", [k, 100n * U, false, t + DAY, C], 10n * E);
  await call(ann, R, "acceptOffer", [(await get(R, "offerCount")) - 1n]);
  ok(!(await site("koop")).on && (await get(W, "owed", [NATIVE, ann])) === SET, "name sold before the page was online: Ann gets the website money back, not Ben");
  await call(ben, W, "start", [k, false, "", 7n * U, C], SET); ok((await site("koop")).tenant === ben, "Ben orders his own");
  await no("NotCore", ann, W, "ended", [k], "someone else ends a website");
  await call(admin, R, "setBlocked", [k, true]);
  await no("IsBlocked", server, W, "publish", [k, HASH], "a page on a blocked name");
  await call(server, W, "cancel", [k]); await no("IsBlocked", ben, W, "start", [k, false, "", 7n * U, C], "ordering on a blocked name", SET);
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
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C], 10n * E);
  await no("IsBlocked", ann, R, "acceptOffer", [0n], "selling a blocked name");
  await call(admin, R, "setBlocked", [n, false]); ok((await goesTo("een")) === ann, "unblocked: payments go to the tenant again"); await call(ann, R, "setContenthash", [n, HASH]);
  await no("BadValue", admin, R, "setTiers", [[{ upTo: V.maxUint128, bps: 2501 }]], "a service fee above 25%");
  await no("BadValue", admin, R, "setRates", [{ month: 0n, year: 1n }], "a rent of zero");
  const L2 = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]), LX = await deploy("NameLink", [ann, TLD, [D, D, D, D, D, D]]);
  await no("BadValue", admin, R, "proposeLink", [LX], "a link that listens to someone else");
  await no("NotOwner", ann, R, "proposeLink", [L2], "a stranger proposes a link");
  await call(admin, R, "proposeLink", [L2]);
  t += T[6] - 1; await no("TooEarly", admin, R, "applyLink", [], "a new link before the 7 days are over");
  await no("BadValue", any, R, "moveNames", [[n]], "moving names before that");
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
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C2], 10n * E);
  await no("BadCoin", ben, R, "makeOffer", [n, 100n * U, false, t + DAY, D], "an offer in some other coin", 10n * E);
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
  const shows = (x) => get(D, "contenthash", [sub(x)]), pays = (x) => get(D, "addressOf", [sub(x)]), subs = async () => (await get(L, "subsOf", [n])).map((x) => x.label + (x.web ? "*" : "")).sort().join();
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
  await no("NotCore", ann, L, "clearWebSubs", [n], "someone else clears the subnames of the website");
  await call(server, W, "publish", [n, HASH]); for (const x of ["menu", "contact"]) await call(server, W, "publishSub", [n, "winkel", x, HASH2]);
  ok((await shows("menu")) === HASH2 && (await subs()) === "contact*,menu*,shop", "the website has two subnames of its own");
  await call(server, W, "publishSub", [n, "winkel", "contact", "0x"]); ok((await shows("contact")) === "0x" && (await subs()) === "menu*,shop", "one page less: that subname is empty");
  await call(ann, W, "setPlan", [n, false, true, C]); t = (await site("winkel")).paidUntil; await call(any, W, "collect", [n]);
  ok((await shows("menu")) === "0x" && (await shows("shop")) === HASH && (await subs()) === "shop", "the website ends: its subnames go, the one of the tenant stays");
  await no("SiteOff", server, W, "publishSub", [n, "winkel", "menu", HASH], "the server publishes a subname without a website");
  for (let i = 1; i < 10; i++) await call(ann, L, "setSub", [n, "winkel", "s" + i, HASH]);
  await no("TooManySubs", ann, L, "setSub", [n, "winkel", "s10", HASH], "an 11th subname");
  await no("TooLong", ann, L, "setSub", [n, "winkel", "s1", "0x" + "00".repeat(129)], "a subname with a link that is too long");
  for (let k = 0; k < 12; k++) await call(ann, R, "setText", [n, "k" + k, "v".repeat(500)]);
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY, C], 10n * E);
  const a = await call(ann, R, "acceptOffer", [0n]); console.log("gas takeover with 10 subnames and 12 texts", a.gas);
  ok((await shows("shop")) === "0x" && (await shows("s9")) === "0x" && (await pays("s9")) === NATIVE && (await subs()) === "", "another tenant: every subname is empty");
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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
