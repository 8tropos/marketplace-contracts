// Measure the weights of market v2 calls, and leave demo data: Alice lists vrcitest-xbxkyx (3 USDC), Alice bids 2 USDC on Bob's vrcitest-zarxxx.
import fs from "node:fs";
import { api, AT, acct, view, exec, setErrAbi, usdcAbi, nftAbi, USDC, K, viem, tokenIdOf, usdc, j } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci.json", "utf8")).DotnsMarket;
const { market: M } = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci2.json", "utf8"));
const abi = art.abi; setErrAbi(abi);
const alice = acct("//Alice"), bob = acct("//Bob");
const enc = (fn: string, args: any[] = []) => viem.encodeFunctionData({ abi, functionName: fn, args });
const now = () => BigInt(Math.floor(Date.now() / 1000));
const zx = await tokenIdOf("vrcitest-zarxxx"), xb = await tokenIdOf("vrcitest-xbxkyx");
const D = (await view(abi, M, "depositOf", [zx])) as bigint, DP = D / 10n ** 8n;
async function w(from: any, data: `0x${string}`, value: bigint, label: string, dest = M) {
  const r: any = await api.apis.ReviveApi.call(from.ss58, dest.toLowerCase(), value, undefined, undefined, viem.hexToBytes(data), AT);
  const ok = r.result.success && (r.result.value.flags & 1) === 0;
  console.log(label, ok ? "ok" : "FAIL", "ref_time", r.weight_required.ref_time, "proof", r.weight_required.proof_size, "storage", j(r.storage_deposit));
}
console.log("owners zx/xb", await view(nftAbi, K.registrar, "ownerOf", [zx]), await view(nftAbi, K.registrar, "ownerOf", [xb]));
await exec(alice, K.registrar, viem.encodeFunctionData({ abi: nftAbi, functionName: "approve", args: [M, xb] }), "Alice approves market for xbxkyx");
const lp = { isListing: true, tokenId: xb, expiry: now() + 30n * 86400n, currency: USDC, price: usdc(3) };
await w(alice, enc("createRequest", [lp]), 0n, "createRequest listing");
const id1 = (await view(abi, M, "nextRequestId")) as bigint;
await exec(alice, M, enc("createRequest", [lp]), `Alice lists vrcitest-xbxkyx for 3 USDC (#${id1})`);
await exec(alice, USDC, viem.encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [M, usdc(2.4)] }), "Alice approves 2.4 USDC (offer 2 + 20 %)");
const op = { isListing: false, tokenId: zx, expiry: now() + 14n * 86400n, currency: USDC, price: usdc(2) };
await w(alice, enc("createRequest", [op]), DP, "createRequest offer");
const id2 = (await view(abi, M, "nextRequestId")) as bigint;
await exec(alice, M, enc("createRequest", [op]), `Alice bids 2 USDC on vrcitest-zarxxx (#${id2})`, DP);
await exec(bob, USDC, viem.encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [M, usdc(3.6)] }), "Bob approves 3.6 USDC (measure only)");
await w(bob, enc("acceptRequest", [id1]), DP, "acceptRequest listing (dry run)");
await exec(bob, USDC, viem.encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [M, 0n] }), "Bob sets his allowance back to 0");
await exec(bob, K.registrar, viem.encodeFunctionData({ abi: nftAbi, functionName: "approve", args: [M, zx] }), "Bob approves market for zarxxx (measure only)");
await w(bob, enc("acceptRequest", [id2]), 0n, "acceptRequest offer (dry run)");
await exec(bob, K.registrar, viem.encodeFunctionData({ abi: nftAbi, functionName: "approve", args: ["0x0000000000000000000000000000000000000000", zx] }), "Bob removes the approval again");
process.exit(0);
