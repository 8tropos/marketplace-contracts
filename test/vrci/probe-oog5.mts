import fs from "node:fs";
import { api, AT, acct, rcall, exec, viem, j } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci5.json", "utf8")).DotnsMarket;
const rA = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-mocks.json", "utf8")).MockRegistrar.abi;
const C5 = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci5.json", "utf8"));
const alice = acct("//Alice"), bob = acct("//Bob");
await exec(alice, C5.mockRegistrar, viem.encodeFunctionData({ abi: rA, functionName: "setQuoteMode", args: [3n] }), "quote burns gas");
const q = viem.encodeFunctionData({ abi: rA, functionName: "quoteTransferFee", args: [1n, bob.h160] });
const t = viem.encodeFunctionData({ abi: art.abi, functionName: "transferFeeOf", args: [1n, bob.h160] });
for (const [lbl, dest, data] of [["direct", C5.mockRegistrar, q], ["market", C5.mockMarket, t]] as any) {
  const r: any = await api.apis.ReviveApi.call(alice.ss58, dest, 0n, undefined, undefined, viem.hexToBytes(data), AT);
  for (const f of [100n, 50n, 10n]) { const lim = { ref_time: r.weight_required.ref_time * f / 100n, proof_size: r.weight_required.proof_size * 2n };
    const r2: any = await api.apis.ReviveApi.call(alice.ss58, dest, 0n, lim, undefined, viem.hexToBytes(data), AT);
    console.log("RES", lbl, f + "%", j({ ok: r2.result.success, v: r2.result.value, used: r2.weight_consumed?.ref_time }, 300)); }
  console.log("RES", lbl, j({ ok: r.result.success, v: r.result.success ? r.result.value : r.result.value, req: r.weight_required, used: r.weight_consumed }, 400));
}
await exec(alice, C5.mockRegistrar, viem.encodeFunctionData({ abi: rA, functionName: "setQuoteMode", args: [0n] }), "quote normal");
process.exit(0);
