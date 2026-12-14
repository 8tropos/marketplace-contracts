// Contract tests for DotnsMarket v2 (buyer pays price + fee + deposit) on Paseo with the PUBLIC dev accounts. Paseo only.
import fs from "node:fs";
import { api, AT, acct, view, rcall, exec, setErrAbi, usdcAbi, nftAbi, USDC, K, viem, tokenIdOf, usdc, fmtU } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci.json", "utf8")).DotnsMarket;
const { market: M } = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci2.json", "utf8"));
const abi = art.abi; setErrAbi(abi);
const alice = acct("//Alice"), bob = acct("//Bob"), charlie = acct("//Charlie");
const REG = K.registrar;
const enc = (fn: string, args: any[] = []) => viem.encodeFunctionData({ abi, functionName: fn, args });
const encN = (fn: string, args: any[]) => viem.encodeFunctionData({ abi: nftAbi, functionName: fn, args });
const encU = (fn: string, args: any[]) => viem.encodeFunctionData({ abi: usdcAbi, functionName: fn, args });
const v = (fn: string, args: any[] = []) => view(abi, M, fn, args);
const nat = async (h: string) => { const l: any = await api.apis.ReviveApi.balance(h, AT); return (l as bigint[]).reduce((s, x, i) => s + (BigInt(x) << (64n * BigInt(i))), 0n); };
const ub = async (h: string) => (await view(usdcAbi, USDC, "balanceOf", [h])) as bigint;
const pas = (w: bigint) => (Number(w) / 1e18).toFixed(4);
const toPlanck = (w: bigint) => w / 10n ** 8n;
const results: string[] = [];
const rec = (ok: boolean, label: string) => { const l = `${ok ? "PASS" : "FAIL"} ${label}`; results.push(l); console.log(l); };
async function refused(from: any, data: `0x${string}`, label: string, value = 0n, dest = M) {
  const r = await rcall(from, dest, data, value); rec(!r.ok, `${label} → ${r.ok ? "WOULD SUCCEED" : r.why}`);
}
async function create(from: any, p: any, value: bigint, label: string) {
  const id = (await v("nextRequestId")) as bigint;
  await exec(from, M, enc("createRequest", [p]), `${label} (request #${id})`, value);
  return id;
}
const snap = async () => ({ aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160), mN: await nat(M) });
const now = () => BigInt(Math.floor(Date.now() / 1000));
const dw = await tokenIdOf("vrcitest-dwccll"), zx = await tokenIdOf("vrcitest-zarxxx"), lz = await tokenIdOf("vrcitest-lzcxxc"), xb = await tokenIdOf("vrcitest-xbxkyx");
const pos = viem.parseAbi(["struct P { address recipient; address asset; uint256 amount; uint64 withdrawAvailableAt; bool released; bool claimed; uint64 redeemableUntil; }", "function getReleasePosition(uint256 tokenId) view returns (P position)"]);
const TX = 10n ** 17n; // tolerance for tx fees (0.1 PAS)

console.log("market v2", M);
// W0 configuration
const [own, fr, fb, mx, ua, rg, dep, tf] = [await v("owner"), await v("feeRecipient"), await v("feeBps"), await v("MAX_FEE_BPS"), await v("currencyAllowed", [USDC]), await v("registry"), await v("depositOf", [zx]), await v("transferFeeOf", [zx, bob.h160])];
rec(own === alice.h160 && fr === charlie.h160 && fb === 2000n && mx === 2500n && ua === true && (rg as string).toLowerCase() === K.registry.toLowerCase() && dep === 10n ** 19n && tf === 0n,
  `W0 config: owner Alice, fee 20 % to Charlie, max 25 %, USDC allowed, registry set, deposit ${pas(dep as bigint)} PAS, dotNS transfer fee Alice→Bob = ${tf}`);
const D = dep as bigint, DP = toPlanck(D);
rec((await v("feeOf", [1_000_003n, 2000n])) === 200_000n && (await v("feeOf", [usdc(100), 2000n])) === usdc(20), "W0b fee maths: 100 → 20 fee, rounding is down (1.000003 → 0.200000)");

// W1 owner rules
console.log("\nW1 owner rules");
await refused(alice, enc("setFee", [charlie.h160, 2501n]), "W1a owner cannot set the fee above 25 %");
await refused(alice, enc("setFee", ["0x0000000000000000000000000000000000000000", 2000n]), "W1b fee recipient cannot be the zero address");
await refused(alice, enc("setFee", [M, 2000n]), "W1c fee recipient cannot be the market itself");
await refused(bob, enc("setFee", [bob.h160, 100n]), "W1d non-owner cannot set the fee");
await refused(bob, enc("setCurrencyAllowed", [bob.h160, true]), "W1e non-owner cannot allow a currency");
await refused(alice, enc("renounceOwnership"), "W1f owner cannot give up ownership (renounce disabled)");
await exec(alice, M, enc("transferOwnership", [bob.h160]), "Alice proposes Bob as new owner");
rec((await v("owner")) === alice.h160 && (await v("pendingOwner")) === bob.h160, "W1g two-step: Alice stays owner until Bob accepts");
await refused(alice, enc("acceptOwnership"), "W1h only the proposed owner can accept");
await exec(bob, M, enc("acceptOwnership"), "Bob accepts ownership");
await exec(bob, M, enc("transferOwnership", [alice.h160]), "Bob proposes Alice again");
await exec(alice, M, enc("acceptOwnership"), "Alice accepts ownership");
rec((await v("owner")) === alice.h160 && (await v("pendingOwner")) === "0x0000000000000000000000000000000000000000", "W1i ownership back with Alice, nothing pending");

// W2 listing: Alice asks 5 USDC for zarxxx, Bob buys: pays 5 + 1 fee + 10 PAS deposit
console.log("\nW2 listing: Alice asks 5 USDC for vrcitest-zarxxx");
await exec(alice, REG, encN("approve", [M, zx]), "Alice approves the market for vrcitest-zarxxx");
const l1 = await create(alice, { isListing: true, tokenId: zx, expiry: now() + 30n * 86400n, currency: USDC, price: usdc(5) }, 0n, "Alice lists vrcitest-zarxxx for 5 USDC");
await refused(alice, enc("acceptRequest", [l1]), "W2a seller cannot buy her own listing", DP);
await exec(bob, USDC, encU("approve", [M, usdc(5.999999)]), "Bob approves 5.999999 USDC (1 unit short)");
await refused(bob, enc("acceptRequest", [l1]), "W2b buying with approval for price only (fee missing) is refused", DP);
await exec(bob, USDC, encU("approve", [M, usdc(6)]), "Bob approves exactly 6 USDC (5 + 20 %)");
await refused(bob, enc("acceptRequest", [l1]), "W2c buying without the deposit is refused", 0n);
await refused(bob, enc("acceptRequest", [l1]), "W2d buying with 1 planck too little is refused", DP - 1n);
await refused(bob, enc("acceptRequest", [l1]), "W2e buying with 1 planck too much is refused (exact amount only)", DP + 1n);
let b = await snap();
await exec(bob, M, enc("acceptRequest", [l1]), "Bob buys (6 USDC + 10 PAS)", DP);
let a = await snap();
let p: any = await view(pos, K.nameEscrow, "getReleasePosition", [zx]);
let o = await view(nftAbi, REG, "ownerOf", [zx]);
console.log(`  Alice USDC +${fmtU(a.aU - b.aU)}, Charlie +${fmtU(a.cU - b.cU)}, Bob −${fmtU(b.bU - a.bU)}; Alice native +${pas(a.aN - b.aN)} PAS, Bob native −${pas(b.bN - a.bN)} PAS (incl. tx fee)`);
rec(o === bob.h160 && a.aU - b.aU === usdc(5) && a.cU - b.cU === usdc(1) && b.bU - a.bU === usdc(6) && a.aN - b.aN === D && b.bN - a.bN > D && b.bN - a.bN < D + TX && p.recipient === bob.h160 && a.mN === b.mN,
  "W2 listing sale: name→Bob, seller gets the full 5, fee 1 (20 %)→Charlie, Bob paid 6 USDC + 10 PAS, deposit→Alice, escrow now Bob's, market keeps nothing");
await refused(bob, enc("acceptRequest", [l1]), "W2f the same listing cannot be bought twice", DP);

// W3 offer: Alice bids 10 USDC on Bob's dwccll: pays 10 + 2 fee + 10 PAS deposit
console.log("\nW3 offer: Alice bids 10 USDC on vrcitest-dwccll");
const offer = { isListing: false, tokenId: dw, expiry: now() + 7n * 86400n, currency: USDC, price: usdc(10) };
await exec(alice, USDC, encU("approve", [M, usdc(10)]), "Alice approves 10 USDC (price only)");
await refused(alice, enc("createRequest", [offer]), "W3a offer with approval for the price only (fee missing) is refused", DP);
await exec(alice, USDC, encU("approve", [M, usdc(12)]), "Alice approves 12 USDC (10 + 20 %)");
await refused(alice, enc("createRequest", [offer]), "W3b offer without the deposit is refused", 0n);
await refused(alice, enc("createRequest", [offer]), "W3c offer with too much deposit is refused", DP + 1n);
await refused(bob, enc("createRequest", [offer]), "W3d owner cannot bid on his own name", DP);
b = await snap();
const o1 = await create(alice, offer, DP, "Alice makes the offer (market holds 10 PAS)");
rec((await nat(M)) - b.mN === D && ((await v("getRequest", [o1])) as any).held === D, "W3e the market holds exactly the 10 PAS of the open offer");
const [val1] = (await v("isRequestValidBatch", [[o1]])) as any;
rec(val1[0] === true, "W3f inbox read: the offer shows as valid");
await refused(bob, enc("acceptRequest", [o1]), "W3g accepting before approving the name is refused");
await exec(bob, REG, encN("approve", [M, dw]), "Bob approves the market for vrcitest-dwccll");
await refused(bob, enc("acceptRequest", [o1]), "W3h seller cannot send native value with an offer acceptance", 1n);
b = await snap();
await exec(bob, M, enc("acceptRequest", [o1]), "Bob accepts the offer");
a = await snap();
o = await view(nftAbi, REG, "ownerOf", [dw]); p = await view(pos, K.nameEscrow, "getReleasePosition", [dw]);
console.log(`  Bob USDC +${fmtU(a.bU - b.bU)}, Charlie +${fmtU(a.cU - b.cU)}, Alice −${fmtU(b.aU - a.aU)}; Bob native +${pas(a.bN - b.bN)} PAS (10 minus his tx fee)`);
rec(o === alice.h160 && a.bU - b.bU === usdc(10) && a.cU - b.cU === usdc(2) && b.aU - a.aU === usdc(12) && a.bN - b.bN > D - TX && a.bN - b.bN < D && b.mN - a.mN === D && p.recipient === alice.h160,
  "W3 offer accepted: name→Alice, seller gets the full 10, fee 2 (20 %)→Charlie, Alice paid 12, held 10 PAS→Bob, market empty again");

// W4 cancel returns the held native value
console.log("\nW4 offer cancel: Alice bids 3 USDC on vrcitest-lzcxxc, then cancels");
await exec(alice, USDC, encU("approve", [M, usdc(3.6)]), "Alice approves 3.6 USDC");
const m0 = await nat(M);
const o2 = await create(alice, { isListing: false, tokenId: lz, expiry: now() + 86400n, currency: USDC, price: usdc(3) }, DP, "Alice makes the offer");
await refused(bob, enc("cancelRequest", [o2]), "W4a someone else cannot cancel the offer");
const aN0 = await nat(alice.h160);
await exec(alice, M, enc("cancelRequest", [o2]), "Alice cancels");
const back = (await nat(alice.h160)) - aN0;
rec(back > D - TX && (await nat(M)) === m0, `W4 cancel returns the 10 PAS (Alice +${pas(back)} PAS after tx fee), market empty`);
await refused(bob, enc("acceptRequest", [o2]), "W4b a cancelled offer cannot be accepted");

// W5 other refusals
console.log("\nW5 refusals");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: xb, expiry: now() + 3600n, currency: USDC, price: 0n }]), "W5a price 0", DP);
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: xb, expiry: now() - 10n, currency: USDC, price: usdc(1) }]), "W5b expiry in the past", DP);
await refused(bob, enc("createRequest", [{ isListing: true, tokenId: lz, expiry: now() + 3600n, currency: USDC, price: usdc(1) }]), "W5c listing without approval");
await refused(alice, enc("createRequest", [{ isListing: true, tokenId: lz, expiry: now() + 3600n, currency: USDC, price: usdc(1) }]), "W5d listing a name you do not own");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: xb, expiry: now() + 3600n, currency: bob.h160, price: usdc(1) }]), "W5e currency that is not allowed", DP);
await refused(bob, enc("createRequest", [{ isListing: true, tokenId: lz, expiry: now() + 3600n, currency: USDC, price: usdc(1) }]), "W5f listing with native value attached", 1n);
rec((await v("depositOf", [999n])) === 0n && (await v("nativeDueFor", [999n, bob.h160])) === 0n, "W5g a name that does not exist has no deposit");

// W6 fee locked per request, buyer pays the locked fee
console.log("\nW6 a fee change does not touch existing requests");
await exec(alice, REG, encN("approve", [M, xb]), "Alice approves the market for vrcitest-xbxkyx");
const l2 = await create(alice, { isListing: true, tokenId: xb, expiry: now() + 86400n, currency: USDC, price: usdc(2) }, 0n, "Alice lists vrcitest-xbxkyx for 2 USDC (fee 20 %)");
await exec(alice, M, enc("setFee", [charlie.h160, 1000n]), "Owner lowers the fee to 10 %");
await exec(bob, USDC, encU("approve", [M, usdc(2.4)]), "Bob approves 2.4 USDC");
b = await snap();
await exec(bob, M, enc("acceptRequest", [l2]), "Bob buys", DP);
a = await snap();
rec(a.cU - b.cU === usdc(0.4) && a.aU - b.aU === usdc(2) && b.bU - a.bU === usdc(2.4), "W6 listing keeps its 20 %: Bob pays 2.40, Alice gets 2, Charlie 0.40, after the fee was lowered");
await exec(alice, M, enc("setFee", [charlie.h160, 2000n]), "Owner sets the fee back to 20 %");
rec((await v("feeBps")) === 2000n, "W6b fee is 20 % again");
const allowLeft = (await view(usdcAbi, USDC, "allowance", [bob.h160, M])) as bigint;
rec(allowLeft === 0n, "W6c no allowance left over after an exact purchase");

fs.writeFileSync("/tmp/dd-signer/vrci2-results.txt", results.join("\n") + "\n");
console.log("\n" + results.join("\n"));
process.exit(0);
