// Local tests of NameRent + NameLink with jumps in time. No network, no real keys.
// Usage: node test.mjs <rent-with-mocks.json>
import fs from "node:fs";
import { createVM } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { Common, Mainnet, Hardfork } from "@ethereumjs/common";
import { createAddressFromString as A, Account, hexToBytes, bytesToHex } from "@ethereumjs/util";
import * as V from "viem";

const art = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const abi = [...art.NameRent.abi, ...art.NameLink.abi, ...art.RentMockUsdc.abi, ...art.RentMockDotns.abi, ...art.RentMockBidder.abi];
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
const coins = async (a) => (await vm.stateManager.getAccount(A(a)))?.balance ?? 0n;

let R, L, D, C, MKBID;
const TLD = V.keccak256(V.concat([ZERO, V.keccak256(V.toHex("dot"))]));
const node = (l) => V.keccak256(V.concat([TLD, V.keccak256(V.toHex(l))]));
const info = (l) => get(R, "infoOf", [node(l)]);
const usd = (a) => get(C, "balanceOf", [a]);
const goesTo = (l) => get(D, "addressOf", [node(l)]);
const hashOf = (l) => get(D, "contenthash", [node(l)]);
const T = [30, 365, 30, 30, 7, 7, 7].map((d) => d * DAY);
const times = { month: T[0], year: T[1], grace: T[2], quarantine: T[3], review: T[4], webGrace: T[5], linkDelay: T[6] };
const RATE = { month: 3n * U, year: 24n * U }, WEB = { month: 2n * U, year: 18n * U };
const TIERS = [{ upTo: 1000n * U, bps: 500 }, { upTo: V.maxUint128, bps: 250 }];

async function setup(clear = false) {
  vm = await createVM({ common });
  t = 1_800_000_000;
  for (const a of [admin, fees, server, mgr, ann, ben, cas, dan, any]) await vm.stateManager.putAccount(A(a), new Account(0n, 1000n * E));
  C = await deploy("RentMockUsdc", []);
  D = await deploy("RentMockDotns", [TLD]);
  if (clear) await call(admin, D, "set", [10n * E, 0n, true]);
  R = await deploy("NameRent", [admin, fees, C, times, RATE, WEB, TIERS]);
  L = await deploy("NameLink", [R, TLD, [D, D, D, D, D, D]]);
  await call(admin, R, "proposeLink", [L]);
  await call(admin, R, "setAccounts", [fees, server, V.zeroAddress]);
  await call(admin, R, "setManager", [mgr, true]);
  for (const a of [ann, ben, cas, dan]) { await call(ann, C, "mint", [a, 1000n * U]); await call(a, C, "approve", [R, MAX]); }
}
async function commit(who, label, secret = ZERO, link = L) {
  const s = await get(R, "secretFor", [who, secret]);
  await call(who, D, "commit", [V.keccak256(V.encodeAbiParameters(V.parseAbiParameters("string,address,bytes32,bool,uint256,uint256"), [label, link, s, false, 10n * E, 1n]))]);
}
const rentArgs = (label, yearly = false, max = 24n * U) => [label, yearly, ZERO, 10n * E, 1n, ZERO, max];
async function rent(who, label, yearly = false) { await commit(who, label); return call(who, R, "rentNew", rentArgs(label, yearly), 10n * E); }
/** Rent a name and let it come back: the tenant stops and the month passes. */
async function freed(label) { await rent(ann, label); await call(ann, R, "setPlan", [node(label), false, true]); t += T[0]; return call(any, R, "collect", [node(label)]); }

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
  await no("NotFree", ben, R, "rentAgain", [node("koffie"), false, 99n * U], "renting a rented name another way", 10n * E);
  await no("NotFree", ben, R, "bid", [node("koffie"), false, 50n * U, 3n * U], "a quarantine bid on a rented name", 10n * E);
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
  await call(admin, R, "setRates", [{ month: 9n * U, year: 90n * U }, WEB]);
  t += T[0];
  await call(any, R, "collect", [n]);
  ok(u0 - (await usd(ann)) === 6n * U, "a higher price does not touch a running lease");
  await call(admin, R, "setRates", [RATE, WEB]);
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
  await no("OnlyBids", ben, R, "rentAgain", [n, false, 999n * U], "renting in quarantine", 10n * E);
  await no("BidTooLow", ben, R, "bid", [n, false, 24n * U - 1n, 3n * U], "a bid below 24 USDC", 10n * E);
  await no("WrongEntry", ben, R, "bid", [n, false, 24n * U, 3n * U], "a bid without the entry amount");
  await no("PriceChanged", ben, R, "bid", [n, false, 24n * U, 2n * U], "a bid with a lower rent", 10n * E);
  const b0 = await usd(ben), c0 = await coins(ben);
  await call(ben, R, "bid", [n, false, 24n * U, 3n * U], 10n * E);
  ok(b0 - (await usd(ben)) === 27n * U && c0 - (await coins(ben)) === 10n * E, "Ben bids 24 USDC: bid, first month and entry amount are set aside");
  await no("BidTooLow", dan, R, "bid", [n, true, 25n * U - 1n, 24n * U], "a bid that is hardly higher", 10n * E);
  await no("NotManager", ben, R, "setPrice", [n, 24n * U, 1n, 1n], "a stranger sets the price");
  await no("BadValue", mgr, R, "setPrice", [n, 23n * U, 0n, 0n], "an own price below 24 USDC");
  t = start + 3 * DAY;
  await call(mgr, R, "setPrice", [n, 100n * U, 5n * U, 0n]);
  ok((await info("koffie")).bid.bidder === V.zeroAddress && (await get(R, "owedUsdc", [ben])) === 27n * U, "an own price in the first 7 days pays the bid back in full");
  await call(ben, R, "withdraw");
  ok((await usd(ben)) === b0 && (await coins(ben)) === c0, "Ben has everything back");
  await no("Nothing", ben, R, "withdraw", [], "withdrawing twice");
  await no("BidTooLow", ben, R, "bid", [n, false, 99n * U, 5n * U], "a bid below the own price", 10n * E);
  await call(ben, R, "bid", [n, false, 100n * U, 5n * U], 10n * E);
  t = start + 8 * DAY;
  await no("HasBid", mgr, R, "setPrice", [n, 500n * U, 0n, 0n], "changing the price after 7 days with a bid on it");
  await no("BiddingOpen", any, R, "settle", [n], "ending the bids early");
  t = start + T[3] - 60;
  await call(dan, R, "bid", [n, true, 105n * U, 24n * U], 10n * E);
  ok((await info("koffie")).freed.bidEnds === t + 600, "a late bid adds time up to 10 minutes");
  t += 599; await no("BiddingOpen", any, R, "settle", [n], "ending inside the extra time");
  t += 1; await no("BiddingOver", ben, R, "bid", [n, false, 900n * U, 5n * U], "a bid after the end", 10n * E);
  await no("HasBid", ben, R, "rentAgain", [n, false, 999n * U], "renting past the winner", 10n * E);
  const f0 = await usd(fees), g0 = await coins(fees);
  await call(any, R, "settle", [n]);
  const i = await info("koffie");
  ok(i.lease.tenant === dan && i.lease.yearly && i.lease.paidUntil === t + T[1], "the highest bidder is the tenant, for a year");
  ok((await goesTo("koffie")) === dan, "payments to the name go to the winner");
  ok((await usd(fees)) - f0 === 129n * U && (await coins(fees)) - g0 === 10n * E, "bid, first year and entry amount are our income");
  ok(i.lease.rates.month === 5n * U && i.lease.rates.year === 24n * U, "the own month rent belongs to the lease, the year rent is the normal one");
  await no("NoBid", any, R, "settle", [n], "settling twice");
  await call(ben, R, "withdraw");
  ok((await usd(ben)) === b0 && (await coins(ben)) === c0, "the loser has everything back");
  ok((await usd(R)) === 0n && (await coins(R)) === 0n, "nothing stays behind in the contract");
});

await part("stop, and rent after the quarantine", async () => {
  await setup(true);
  const f = await freed("boek"), n = node("boek");
  ok(f.names.includes("CameFree") && (await get(D, "clears")) === 1n, "stopped: the lease ends at the paid date, `clear` is used where it exists");
  const s = t; t = s + T[3] - 1;
  await no("OnlyBids", ben, R, "rentAgain", [n, false, 99n * U], "renting one second too early", 10n * E);
  t += 1;
  await no("BiddingOver", ben, R, "bid", [n, false, 24n * U, 3n * U], "bidding after the quarantine", 10n * E);
  await call(admin, D, "set", [15n * E, 0n, true]);
  await no("WrongEntry", ben, R, "rentAgain", [n, false, 99n * U], "the entry amount follows the deposit of today", 10n * E);
  const g0 = await coins(fees);
  await call(ben, R, "rentAgain", [n, false, 3n * U], 15n * E);
  ok((await coins(fees)) - g0 === 15n * E && (await usd(ben)) === 997n * U, "no bids and no own price: rented at the normal rent plus entry amount");
  ok((await goesTo("boek")) === ben, "payments to the name go to the next tenant");
  await call(admin, D, "set", [10n * E, 0n, true]);
  await freed("pen"); await call(mgr, R, "setPrice", [node("pen"), 200n * U, 0n, 40n * U]); t += T[3];
  await no("PriceChanged", cas, R, "rentAgain", [node("pen"), true, 239n * U], "own price above what was agreed", 10n * E);
  await call(cas, R, "rentAgain", [node("pen"), true, 240n * U], 10n * E);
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
  await no("BadValue", ann, R, "makeOffer", [n, 500n * U, false, t + DAY], "an offer to yourself", 10n * E);
  await no("WrongEntry", ben, R, "makeOffer", [n, 500n * U, false, t + DAY], "an offer without the entry amount");
  await call(ben, R, "makeOffer", [n, 500n * U, true, t + DAY], 10n * E);
  await call(cas, R, "makeOffer", [n, 300n * U, false, t + DAY], 10n * E);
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
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + DAY], 10n * E);
  t += DAY; await no("OfferGone", ben, R, "acceptOffer", [2n], "accepting an offer that ended");
  await call(dan, R, "makeOffer", [n, 100n * U, false, t + 90 * DAY], 10n * E);
  await call(dan, C, "burn", [dan]);
  await no("NotPaid", ben, R, "acceptOffer", [3n], "the bidder has no money left");
  ok((await info("fiets")).lease.tenant === ben, "then nothing changes");
  await call(dan, C, "mint", [dan, 1000n * U]); t = end;
  await no("NotPaid", ben, R, "acceptOffer", [3n], "selling a lease with rent due");
  ok((await get(R, "feeFor", [2000n * U])) === 500n * U, "service fee counts per part");
});

await part("website", async () => {
  await setup();
  await rent(ann, "site", true); const n = node("site"), P = JSON.stringify({ title: "Site" });
  await no("WebOff", server, R, "publish", [n, HASH], "the server puts a page on a name without website");
  await no("PriceChanged", ann, R, "startWeb", [n, false, P, 1n * U], "website above what was agreed");
  await no("TooLong", ann, R, "startWeb", [n, false, "x".repeat(4097), 2n * U], "a page that is too long");
  await no("NotTenant", ben, R, "startWeb", [n, false, P, 2n * U], "someone else starts the website");
  await call(ann, R, "startWeb", [n, false, P, 2n * U]);
  ok((await usd(ann)) === 974n * U && (await info("site")).page === P, "website per month next to a name per year");
  await no("NotPublisher", ann, R, "publish", [n, HASH], "someone else publishes");
  await call(server, R, "publish", [n, HASH]);
  ok((await hashOf("site")) === HASH, "the server puts the page on the name");
  await no("WebOn", ann, R, "setContenthash", [n, HASH2], "an own link next to our page");
  await no("WebOn", ann, R, "startWeb", [n, false, P, 2n * U], "starting twice");
  await call(ann, R, "setPage", [n, "{}"]);
  t += T[0];
  ok((await call(any, R, "collect", [n])).names.join() === "WebCollected" && (await usd(ann)) === 972n * U, "only the website is due: 2 USDC");
  await no("NotDue", any, R, "collect", [n], "a second time for the same month");
  await call(ann, C, "burn", [ann]); t += T[0];
  await call(any, R, "collect", [n]); ok((await hashOf("site")) === HASH, "website not paid: stays on for 7 days");
  t += T[5]; await call(any, R, "collect", [n]);
  ok((await hashOf("site")) === "0x" && !(await info("site")).web.on && (await info("site")).lease.tenant === ann, "then the page is off, the name stays rented");
  await call(ann, R, "setContenthash", [n, HASH2]); ok((await hashOf("site")) === HASH2, "the tenant can use an own website again");
  await call(ann, C, "mint", [ann, 100n * U]);
  await call(ann, R, "startWeb", [n, true, P, 18n * U]); await call(server, R, "publish", [n, HASH]);
  await call(ann, R, "setPlan", [n, true, true]); t = (await info("site")).lease.paidUntil;
  const u0 = await usd(ann); await call(any, R, "collect", [n]);
  ok((await hashOf("site")) === "0x" && (await info("site")).page === "" && (await usd(ann)) === u0, "the name stops: page and texts are gone at once, nothing more is taken");
  await no("WebOff", server, R, "publish", [n, HASH], "the server publishes on a name that stopped");
  await rent(ben, "web2"); const m = node("web2");
  await call(ben, R, "startWeb", [m, false, P, 2n * U]); await call(ben, R, "setWebPlan", [m, false, true]);
  t += T[0]; await call(any, R, "collect", [m]);
  ok(!(await info("web2")).web.on && (await info("web2")).lease.tenant === ben && (await usd(ben)) === 992n * U, "website stopped at the end of the month, the name goes on");
});

await part("owner, abuse, new link, closing", async () => {
  await setup();
  await call(admin, R, "transferOwnership", [cas]); ok(V.isAddressEqual(await get(R, "owner"), cas), "before the first name the ownership goes over at once");
  await call(cas, R, "transferOwnership", [admin]);
  await rent(ann, "een"); await rent(ben, "twee"); const n = node("een");
  await call(ann, R, "setContenthash", [n, HASH]);
  await no("NotOwner", mgr, R, "setBlocked", [n, true], "a manager blocks a name");
  await no("NotOwner", mgr, R, "setRates", [RATE, WEB], "a manager changes the prices");
  await call(admin, R, "setBlocked", [n, true]);
  ok((await hashOf("een")) === "0x" && (await info("een")).lease.tenant === ann, "blocked: website off, lease stays");
  await no("IsBlocked", ann, R, "setContenthash", [n, HASH], "changing a blocked name");
  await call(ben, R, "makeOffer", [n, 100n * U, false, t + DAY], 10n * E);
  await no("IsBlocked", ann, R, "acceptOffer", [0n], "selling a blocked name");
  await call(admin, R, "setBlocked", [n, false]); ok((await goesTo("een")) === ann, "unblocked: payments go to the tenant again"); await call(ann, R, "setContenthash", [n, HASH]);
  await no("BadValue", admin, R, "setTiers", [[{ upTo: V.maxUint128, bps: 2501 }]], "a service fee above 25%");
  await no("BadValue", admin, R, "setRates", [{ month: 0n, year: 1n }, WEB], "a rent of zero");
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
  await call(ann, X, "go", [R, enc("bid", [n, false, 24n * U, 3n * U])], 10n * E);
  await call(ben, R, "bid", [n, false, 26n * U, 3n * U], 10n * E);
  ok((await info("doel")).bid.bidder === ben, "a bidder that refuses coins cannot stop the next bid");
  await no("NotPaid", ann, X, "go", [R, enc("withdraw")], "it cannot withdraw while it refuses coins");
  await call(ann, X, "set", [true, enc("withdraw")]);
  await call(ann, X, "go", [R, enc("withdraw")]);
  ok(!(await get(X, "againWorked")) && (await usd(X)) === 100n * U && (await coins(X)) === 10n * E, "withdrawing again while being paid does not work");
  ok((await usd(R)) === 29n * U && (await coins(R)) === 10n * E, "the money of Ben is untouched");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
