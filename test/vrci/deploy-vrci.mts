// Deploy DotnsMarket v2 on Paseo with //Alice as owner, 20 % fee to //Charlie (placeholder for the VRCI address). Paseo only.
import fs from "node:fs";
import { api, AT, j, viem, acct, send, K, USDC } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci.json", "utf8")).DotnsMarket;
const alice = acct("//Alice"), charlie = acct("//Charlie");
const ctor = viem.encodeAbiParameters(
  [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }],
  [alice.h160, K.registrar, K.nameEscrow, K.registry, USDC, charlie.h160, 2000n]);
const code = viem.hexToBytes(art.bytecode + ctor.slice(2));
const r: any = await api.apis.ReviveApi.instantiate(alice.ss58, 0n, undefined, undefined, { type: "Upload", value: code }, new Uint8Array(), undefined, AT);
if (!r.result.success || (r.result.value.result.flags & 1)) throw new Error("dry run: " + j(r.result, 600));
const addr = typeof r.result.value.addr === "string" ? r.result.value.addr : r.result.value.addr.asHex();
console.log("dry ok", addr, "deposit", j(r.storage_deposit));
const tx = api.tx.Revive.instantiate_with_code({ value: 0n, weight_limit: { ref_time: r.weight_required.ref_time * 2n, proof_size: r.weight_required.proof_size * 2n }, storage_deposit_limit: 10n ** 13n, code, data: new Uint8Array(), salt: undefined });
const s = await send(tx, alice.signer);
if (!s.ok) throw new Error("failed: " + s.err);
console.log("DotnsMarket deployed in block", s.block, "at", addr);
fs.writeFileSync("/tmp/dd-signer/market-vrci2.json", JSON.stringify({ market: addr, block: s.block, owner: alice.h160, feeRecipient: charlie.h160, feeBps: 2000, version: 2 }, null, 1));
process.exit(0);
