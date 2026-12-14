// Contract tests for DotnsMarket on Paseo with the PUBLIC dev accounts. Paseo only.
import fs from "node:fs";
import { api, AT, acct, view, rcall, exec, setErrAbi, usdcAbi, nftAbi, USDC, K, viem, tokenIdOf, usdc, fmtU, j } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci.json", "utf8")).DotnsMarket;
const { market: M } = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci.json", "utf8"));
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
const toPlanck = (w: bigint) => w / 10n ** 8n; // EVM wei (18 dec) -> native planck (10 dec)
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
const now = () => BigInt(Math.floor(Date.now() / 1000));
const dw = await tokenIdOf("vrcitest-dwccll"), zx = await tokenIdOf("vrcitest-zarxxx"), lz = await tokenIdOf("vrcitest-lzcxxc"), xb = await tokenIdOf("vrcitest-xbxkyx");

console.log("market", M);
// V0 configuration
const [own, fr, fb, mx, ua, dep] = [await v("owner"), await v("feeRecipient"), await v("feeBps"), await v("MAX_FEE_BPS"), await v("currencyAllowed", [USDC]), await v("depositOf", [zx])];
rec(own === alice.h160 && fr === charlie.h160 && fb === 2000n && mx === 2500n && ua === true && dep === 10n ** 19n,
  `V0 config: owner Alice, fee 20 % to Charlie, max 25 %, USDC allowed, deposit of a name = ${pas(dep as bigint)} PAS`);
const D = dep as bigint, DP = toPlanck(D);

// V1 fee ceiling and owner-only
await refused(alice, enc("setFee", [charlie.h160, 2501n]), "V1a owner cannot set the fee above 25 %");
await refused(bob, enc("setFee", [bob.h160, 100n]), "V1b non-owner cannot set the fee");
await refused(bob, enc("setCurrencyAllowed", [bob.h160, true]), "V1c non-owner cannot allow a currency");

// V2 listing: Alice sells dwccll for 10 USDC, Bob buys
console.log("\nV2 listing: Alice sells vrcitest-dwccll for 10 USDC");
await exec(alice, REG, encN("approve", [M, dw]), "Alice approves the market for vrcitest-dwccll");
const l1 = await create(alice, { isListing: true, tokenId: dw, expiry: now() + 30n * 86400n, currency: USDC, price: usdc(10) }, 0n, "Alice lists vrcitest-dwccll");
await exec(bob, USDC, encU("approve", [M, usdc(10)]), "Bob approves exactly 10 USDC");
await refused(bob, enc("acceptRequest", [l1]), "V2a buying without refunding the deposit is refused", 0n);
await refused(bob, enc("acceptRequest", [l1]), "V2b buying with too little deposit is refused", DP - 1n);
let b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160) };
await exec(bob, M, enc("acceptRequest", [l1]), "Bob buys listing (pays 10 USDC + 10 PAS deposit refund)", DP);
let a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160) };
const pos = viem.parseAbi(["struct P { address recipient; address asset; uint256 amount; uint64 withdrawAvailableAt; bool released; bool claimed; uint64 redeemableUntil; }", "function getReleasePosition(uint256 tokenId) view returns (P position)"]);
let p: any = await view(pos, K.nameEscrow, "getReleasePosition", [dw]);
let o = await view(nftAbi, REG, "ownerOf", [dw]);
console.log(`  Alice USDC +${fmtU(a.aU - b.aU)}, Charlie +${fmtU(a.cU - b.cU)}, Bob −${fmtU(b.bU - a.bU)}; Alice native +${pas(a.aN - b.aN)} PAS, Bob native −${pas(b.bN - a.bN)} PAS (incl. tx fee)`);
rec(o === bob.h160 && a.aU - b.aU === usdc(8) && a.cU - b.cU === usdc(2) && b.bU - a.bU === usdc(10) && a.aN - b.aN === D && p.recipient === bob.h160,
  "V2 listing sale: name→Bob, 8→Alice, 2 (20 %)→Charlie, Bob paid exactly 10 USDC, 10 PAS deposit→Alice, escrow position now Bob's");
await refused(bob, enc("acceptRequest", [l1]), "V2c the same listing cannot be bought twice", DP);

// V3 offer: Bob bids 6 USDC on Alice's zarxxx, valid 7 days; Alice accepts
console.log("\nV3 offer: Bob bids 6 USDC on vrcitest-zarxxx (not listed), valid 7 days");
await exec(bob, USDC, encU("approve", [M, usdc(6)]), "Bob approves exactly 6 USDC");
const offer = { isListing: false, tokenId: zx, expiry: now() + 7n * 86400n, currency: USDC, price: usdc(6) };
await refused(bob, enc("createRequest", [offer]), "V3a offer without the deposit is refused", 0n);
await refused(alice, enc("createRequest", [offer]), "V3b owner cannot bid on her own name", DP);
const mBefore = await nat(M);
const o1 = await create(bob, offer, DP, "Bob makes the offer (holds 10 PAS deposit in the market)");
rec((await nat(M)) - mBefore === D, "V3c the market holds exactly the 10 PAS deposit of the open offer");
const [val1] = (await v("isRequestValidBatch", [[o1]])) as any;
rec(val1[0] === true, "V3d inbox read: the offer shows as valid for Alice");
await refused(alice, enc("acceptRequest", [o1]), "V3e accepting before approving the name is refused");
await exec(alice, REG, encN("approve", [M, zx]), "Alice approves the market for vrcitest-zarxxx");
b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160) };
await exec(alice, M, enc("acceptRequest", [o1]), "Alice accepts the offer");
a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: await nat(alice.h160), bN: await nat(bob.h160) };
o = await view(nftAbi, REG, "ownerOf", [zx]); p = await view(pos, K.nameEscrow, "getReleasePosition", [zx]);
const aliceNat = a.aN - b.aN;
console.log(`  Alice USDC +${fmtU(a.aU - b.aU)}, Charlie +${fmtU(a.cU - b.cU)}, Bob −${fmtU(b.bU - a.bU)}; Alice native +${pas(aliceNat)} PAS (10 minus her tx fee)`);
rec(o === bob.h160 && a.aU - b.aU === usdc(4.8) && a.cU - b.cU === usdc(1.2) && b.bU - a.bU === usdc(6) && aliceNat > D - 10n ** 17n && aliceNat < D && (await nat(M)) === mBefore && p.recipient === bob.h160,
  "V3 offer accepted: name→Bob, 4.80→Alice, 1.20 (20 %)→Charlie, Bob paid exactly 6, held 10 PAS→Alice, market empty again");

// V4 cancel returns the held deposit
console.log("\nV4 offer cancel: Alice bids 3 USDC on Bob's vrcitest-lzcxxc, then cancels");
await exec(alice, USDC, encU("approve", [M, usdc(3)]), "Alice approves exactly 3 USDC");
const o2 = await create(alice, { isListing: false, tokenId: lz, expiry: now() + 86400n, currency: USDC, price: usdc(3) }, DP, "Alice makes the offer");
await refused(bob, enc("cancelRequest", [o2]), "V4a someone else cannot cancel the offer");
const aN0 = await nat(alice.h160);
await exec(alice, M, enc("cancelRequest", [o2]), "Alice cancels");
const back = (await nat(alice.h160)) - aN0;
rec(back > D - 10n ** 17n && (await nat(M)) === mBefore, `V4 cancel returns the 10 PAS deposit (Alice +${pas(back)} PAS after tx fee), market empty`);
await refused(bob, enc("acceptRequest", [o2]), "V4b a cancelled offer cannot be accepted");

// V5 other refusals
console.log("\nV5 refusals");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: dw, expiry: now() - 10n, currency: USDC, price: usdc(1) }]), "V5a expiry in the past", 0n);
await refused(bob, enc("createRequest", [{ isListing: true, tokenId: zx, expiry: now() + 3600n, currency: USDC, price: usdc(1) }]), "V5b listing without approval");
await refused(alice, enc("createRequest", [{ isListing: true, tokenId: zx, expiry: now() + 3600n, currency: USDC, price: usdc(1) }]), "V5c listing a name you do not own");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: dw, expiry: now() + 3600n, currency: bob.h160, price: usdc(1) }]), "V5d currency that is not allowed", 0n);
await refused(alice, enc("createRequest", [{ isListing: false, tokenId: zx, expiry: now() + 3600n, currency: USDC, price: usdc(500) }]), "V5e offer above your USDC balance/approval", DP);

// V6 fee locked per request
console.log("\nV6 a fee change does not touch existing requests");
await exec(bob, REG, encN("approve", [M, xb]), "Bob approves the market for vrcitest-xbxkyx");
const l2 = await create(bob, { isListing: true, tokenId: xb, expiry: now() + 86400n, currency: USDC, price: usdc(5) }, 0n, "Bob lists vrcitest-xbxkyx for 5 USDC (fee 20 %)");
await exec(alice, M, enc("setFee", [charlie.h160, 1000n]), "Owner lowers the fee to 10 %");
await exec(alice, USDC, encU("approve", [M, usdc(5)]), "Alice approves exactly 5 USDC");
b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: 0n, bN: 0n };
await exec(alice, M, enc("acceptRequest", [l2]), "Alice buys", DP);
a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), aN: 0n, bN: 0n };
rec(a.cU - b.cU === usdc(1) && a.bU - b.bU === usdc(4) && b.aU - a.aU === usdc(5), "V6 listing keeps its 20 % (1 → Charlie, 4 → Bob) after the fee was lowered");
await exec(alice, M, enc("setFee", [charlie.h160, 2000n]), "Owner sets the fee back to 20 %");
rec((await v("feeBps")) === 2000n, "V6b fee is 20 % again");

fs.writeFileSync("/tmp/dd-signer/vrci-results.txt", results.join("\n") + "\n");
console.log("\n" + results.join("\n"));
process.exit(0);
