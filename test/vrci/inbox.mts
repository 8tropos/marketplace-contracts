// Demo data + inbox read without logs: counter from storage slot 255, then getRequestBatch / isRequestValidBatch.
import fs from "node:fs";
import { acct, viem, K, USDC, usdc, fmtU, view, exec, nftAbi, usdcAbi, tokenIdOf, setErrAbi, pc } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts.json", "utf8"));
const M = JSON.parse(fs.readFileSync("/tmp/dd-signer/market.json", "utf8")).proxy as `0x${string}`;
const MA = art.SequenceMarket.abi; setErrAbi(MA);
const alice = acct("//Alice"), bob = acct("//Bob");
const REG = K.registrar as `0x${string}`;
const enc = (f: string, a: any[]) => viem.encodeFunctionData({ abi: MA, functionName: f, args: a });
const exp = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
const zar = await tokenIdOf("vrcitest-zarxxx"), dw = await tokenIdOf("vrcitest-dwccll");
if (process.argv[2] === "seed") {
  // Bob bids 12 USDC on Alice's vrcitest-zarxxx (not listed); Alice lists vrcitest-dwccll for 15 USDC. Both stay open 30 days as demo data.
  await exec(bob, USDC, viem.encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [M, usdc(12.3)] }), "Bob approves 12.30 USDC (12 + 2.5 % service fee)");
  await exec(bob, M, enc("createRequest", [{ isListing: false, isERC1155: false, tokenContract: REG, tokenId: zar, quantity: 1n, expiry: exp, currency: USDC, pricePerToken: usdc(12) }]), "Bob offers 12 USDC on vrcitest-zarxxx");
  await exec(alice, REG, viem.encodeFunctionData({ abi: nftAbi, functionName: "approve", args: [M, dw] }), "Alice approves the market for vrcitest-dwccll");
  await exec(alice, M, enc("createRequest", [{ isListing: true, isERC1155: false, tokenContract: REG, tokenId: dw, quantity: 1n, expiry: exp, currency: USDC, pricePerToken: usdc(15) }]), "Alice lists vrcitest-dwccll for 15 USDC");
}
// --- what the web app would do, read-only ---
const raw = await pc.getStorageAt({ address: M, slot: viem.toHex(255, { size: 32 }) });
const n = BigInt(raw ?? 0);
const ids = Array.from({ length: Number(n) }, (_, i) => BigInt(i));
const [valid, reqs] = (await view(MA, M, "isRequestValidBatch", [ids, ids.map(() => 0n)])) as any;
console.log("requests created:", n.toString());
const me = alice.h160.toLowerCase();
const mine = new Set([zar, dw].map(String)); // in the app: the token ids from My Names
for (let i = 0; i < ids.length; i++) {
  const r = reqs[i]; if (r.creator === "0x0000000000000000000000000000000000000000") continue;
  const kind = r.isListing ? "listing" : "offer";
  const forMe = !r.isListing && mine.has(String(r.tokenId)) && r.creator.toLowerCase() !== me;
  console.log(`#${i} ${kind} ${fmtU(r.pricePerToken)} USDC valid=${valid[i]} expiry=${new Date(Number(r.expiry) * 1000).toISOString().slice(0, 16)}${forMe ? "  ← NEW OFFER in Alice's inbox" : ""}`);
}
process.exit(0);
