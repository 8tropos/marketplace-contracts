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
const D = (await v("depositOf", [zx])) as bigint, DP = toPlanck(D);
// W2 rerun with exact native checks (the acceptor also gets the request's storage deposit back, so only non-signers are checked exactly)
console.log("\nW2r listing: Bob asks 1 USDC for vrcitest-xbxkyx, Alice buys");
await exec(bob, REG, encN("approve", [M, xb]), "Bob approves the market for vrcitest-xbxkyx");
const l1 = await create(bob, { isListing: true, tokenId: xb, expiry: now() + 86400n, currency: USDC, price: usdc(1) }, 0n, "Bob lists vrcitest-xbxkyx for 1 USDC");
await exec(alice, USDC, encU("approve", [M, usdc(1.2)]), "Alice approves 1.2 USDC");
let b = await snap();
await exec(alice, M, enc("acceptRequest", [l1]), "Alice buys (1.2 USDC + 10 PAS)", DP);
let a = await snap();
console.log(`  Bob USDC +${fmtU(a.bU - b.bU)}, Charlie +${fmtU(a.cU - b.cU)}, Alice −${fmtU(b.aU - a.aU)}; Bob native +${pas(a.bN - b.bN)}, Alice native −${pas(b.aN - a.aN)} (incl. tx fee, minus storage refund), market ${pas(a.mN - b.mN)}`);
rec((await view(nftAbi, REG, "ownerOf", [xb])) === alice.h160 && a.bU - b.bU === usdc(1) && a.cU - b.cU === usdc(0.2) && b.aU - a.aU === usdc(1.2) && a.bN - b.bN === D && a.mN === b.mN && b.aN - a.aN > D - 2n * TX && b.aN - a.aN < D + 2n * TX,
  "W2r listing: seller gets the full 1 + exactly 10 PAS, fee 0.2→Charlie, buyer paid 1.2 USDC + ~10 PAS, market keeps nothing");
console.log("\nW3r offer: Bob bids 1 USDC on vrcitest-zarxxx, Alice accepts");
await exec(bob, USDC, encU("approve", [M, usdc(1.2)]), "Bob approves 1.2 USDC");
const o1 = await create(bob, { isListing: false, tokenId: zx, expiry: now() + 86400n, currency: USDC, price: usdc(1) }, DP, "Bob makes the offer (holds 10 PAS)");
await exec(alice, REG, encN("approve", [M, zx]), "Alice approves the market for vrcitest-zarxxx");
b = await snap();
await exec(alice, M, enc("acceptRequest", [o1]), "Alice accepts");
a = await snap();
console.log(`  Alice USDC +${fmtU(a.aU - b.aU)}, Charlie +${fmtU(a.cU - b.cU)}, Bob −${fmtU(b.bU - a.bU)}; Alice native +${pas(a.aN - b.aN)}, Bob native ${pas(a.bN - b.bN)}, market ${pas(a.mN - b.mN)}`);
rec((await view(nftAbi, REG, "ownerOf", [zx])) === bob.h160 && a.aU - b.aU === usdc(1) && a.cU - b.cU === usdc(0.2) && b.bU - a.bU === usdc(1.2) && a.bN >= b.bN && a.bN - b.bN <= 2n * 10n ** 16n && b.mN - a.mN === D && a.aN - b.aN > D - 2n * TX && a.aN - b.aN < D + 2n * TX,
  "W3r offer: seller gets the full 1 + ~10 PAS, fee 0.2→Charlie, bidder paid 1.2 USDC (10 PAS was already held; only the 0.01 PAS approval deposit came back), market back to empty");
await refused(bob, enc("createRequest", [{ isListing: false, tokenId: xb, expiry: now() - 3600n, currency: USDC, price: usdc(1) }]), "W5b expiry one hour in the past", DP);
fs.writeFileSync("/tmp/dd-signer/vrci2-results-c.txt", results.join("\n") + "\n");
process.exit(0);
