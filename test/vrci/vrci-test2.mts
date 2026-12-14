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
const D = (await v("depositOf", [zx])) as bigint, DP = toPlanck(D);
// state now: Bob owns zarxxx, dwccll, lzcxxc; Alice owns xbxkyx
console.log("\nV3 (rerun) offer: Alice bids 2 USDC on Bob's vrcitest-zarxxx; Bob accepts");
await exec(alice, USDC, encU("approve", [M, usdc(2)]), "Alice approves exactly 2 USDC");
const mBefore = await nat(M);
const o1 = await create(alice, { isListing: false, tokenId: zx, expiry: now() + 7n * 86400n, currency: USDC, price: usdc(2) }, DP, "Alice makes the offer");
await exec(bob, REG, encN("approve", [M, zx]), "Bob approves the market for vrcitest-zarxxx");
let b = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), bN: await nat(bob.h160) };
const r = await exec(bob, M, enc("acceptRequest", [o1]), "Bob accepts the offer");
let a = { aU: await ub(alice.h160), bU: await ub(bob.h160), cU: await ub(charlie.h160), bN: await nat(bob.h160) };
const o = await view(nftAbi, REG, "ownerOf", [zx]);
const pos = viem.parseAbi(["struct P { address recipient; address asset; uint256 amount; uint64 withdrawAvailableAt; bool released; bool claimed; uint64 redeemableUntil; }", "function getReleasePosition(uint256 tokenId) view returns (P position)"]);
const p: any = await view(pos, K.nameEscrow, "getReleasePosition", [zx]);
const fee = (r.events ?? []).find((e: any) => e.type === "TransactionPayment")?.value?.value?.actual_fee;
console.log(`  Bob USDC +${fmtU(a.bU - b.bU)}, Charlie +${fmtU(a.cU - b.cU)}, Alice −${fmtU(b.aU - a.aU)}; Bob native ${pas(a.bN - b.bN)} PAS (10 + storage refund − tx fee ${fee ?? "?"})`);
rec(o === alice.h160 && a.bU - b.bU === usdc(1.6) && a.cU - b.cU === usdc(0.4) && b.aU - a.aU === usdc(2) && a.bN - b.bN > D - 10n ** 17n && (await nat(M)) === mBefore && p.recipient === alice.h160,
  "V3 offer accepted: name→Alice, 1.60→Bob, 0.40 (20 %)→Charlie, Alice paid exactly 2, held 10 PAS→Bob, market empty, escrow position Alice's");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: xb, expiry: now() - 3600n, currency: USDC, price: usdc(1) }]), "V5a offer with an expiry in the past", DP);

console.log("\nV7 due date: Bob bids 1 USDC on Alice's vrcitest-xbxkyx, valid 60 s");
await exec(bob, USDC, encU("approve", [M, usdc(1)]), "Bob approves exactly 1 USDC");
const o3 = await create(bob, { isListing: false, tokenId: xb, expiry: now() + 60n, currency: USDC, price: usdc(1) }, DP, "Bob makes a 60-second offer");
await exec(alice, REG, encN("approve", [M, xb]), "Alice approves the market for vrcitest-xbxkyx");
const r0 = await rcall(alice, M, enc("acceptRequest", [o3]));
rec(r0.ok, "V7a before the due date the offer can be accepted (dry run only)");
await new Promise((res) => setTimeout(res, 90000));
await refused(alice, enc("acceptRequest", [o3]), "V7b after the due date the offer cannot be accepted");
const [val] = (await v("isRequestValidBatch", [[o3]])) as any;
rec(val[0] === false, "V7c inbox read marks the expired offer as invalid");
const bN0 = await nat(bob.h160);
await exec(bob, M, enc("cancelRequest", [o3]), "Bob takes his expired offer back");
rec((await nat(bob.h160)) - bN0 > D - 10n ** 17n && (await nat(M)) === mBefore, "V7d cancelling an expired offer returns the 10 PAS deposit");
console.log("\n" + results.join("\n"));
fs.appendFileSync("/tmp/dd-signer/vrci-results.txt", "--- rerun ---\n" + results.join("\n") + "\n");
process.exit(0);
