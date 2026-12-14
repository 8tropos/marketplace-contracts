// Deploy the DotnsMarket v4 APP instance on Paseo: real dotNS, owner = Koen's Contracts address, fee = Koen's Fees address.
// Signed by the public dev account //Alice (only pays the deploy). Paseo only.
import fs from "node:fs";
import { api, AT, j, viem, acct, send, K, USDC } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci4.json", "utf8")).DotnsMarket;
const alice = acct("//Alice");
const OWNER = "0x3c303e9275B88e1BaD58dE75804772BaB565d00F", FEES = "0x39d2e724D3CD75C5034e1894ffd678b97CdfBDF1";
const MAX = (1n << 128n) - 1n, U = 1_000_000n;
const TIERS = [
  { upTo: 10_000n * U, bps: 2000 }, { upTo: 100_000n * U, bps: 1000 }, { upTo: 1_000_000n * U, bps: 500 },
  { upTo: 10_000_000n * U, bps: 250 }, { upTo: MAX, bps: 100 },
];
const marketCtor = [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "tuple[]", components: [{ name: "upTo", type: "uint128" }, { name: "bps", type: "uint16" }] }, { type: "uint128" }];
const ctor = viem.encodeAbiParameters(marketCtor as any, [OWNER, K.registrar, K.nameEscrow, K.registry, USDC, FEES, TIERS, U] as any).slice(2);
const code = viem.hexToBytes(art.bytecode + ctor);
const r: any = await api.apis.ReviveApi.instantiate(alice.ss58, 0n, undefined, undefined, { type: "Upload", value: code }, new Uint8Array(), undefined, AT);
if (!r.result.success || (r.result.value.result.flags & 1)) throw new Error("dry run: " + j(r.result, 600));
const addr = typeof r.result.value.addr === "string" ? r.result.value.addr : r.result.value.addr.asHex();
const tx = api.tx.Revive.instantiate_with_code({ value: 0n, weight_limit: { ref_time: r.weight_required.ref_time * 2n, proof_size: r.weight_required.proof_size * 2n }, storage_deposit_limit: 10n ** 13n, code, data: new Uint8Array(), salt: undefined });
const s = await send(tx, alice.signer);
if (!s.ok) throw new Error("deploy failed: " + s.err);
console.log("DotnsMarket v4 (app) deployed in block", s.block, "at", addr);
fs.writeFileSync("/tmp/dd-signer/market-vrci4-app.json", JSON.stringify({ market: addr, block: s.block, owner: OWNER, feeRecipient: FEES, tiers: TIERS.map((t) => ({ upTo: t.upTo.toString(), bps: t.bps })), minPrice: U.toString(), version: 4 }, null, 1));
process.exit(0);
