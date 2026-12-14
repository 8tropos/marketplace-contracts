// Deploy DotnsMarket v4 TEST instances on Paseo: one on real dotNS, one on the v3 test mocks. Owner //Alice, fee to //Charlie (test only). Paseo only.
import fs from "node:fs";
import { api, AT, j, viem, acct, send, K, USDC } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci4.json", "utf8")).DotnsMarket;
const mk = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-mocks.json", "utf8"));
const alice = acct("//Alice"), charlie = acct("//Charlie");
const MAX = (1n << 128n) - 1n, U = 1_000_000n;
export const TIERS = [
  { upTo: 10_000n * U, bps: 2000 }, { upTo: 100_000n * U, bps: 1000 }, { upTo: 1_000_000n * U, bps: 500 },
  { upTo: 10_000_000n * U, bps: 250 }, { upTo: MAX, bps: 100 },
];
async function deploy(bytecode: string, ctorTypes: any[], args: any[], label: string) {
  const ctor = ctorTypes.length ? viem.encodeAbiParameters(ctorTypes, args).slice(2) : "";
  const code = viem.hexToBytes(bytecode + ctor);
  const r: any = await api.apis.ReviveApi.instantiate(alice.ss58, 0n, undefined, undefined, { type: "Upload", value: code }, new Uint8Array(), undefined, AT);
  if (!r.result.success || (r.result.value.result.flags & 1)) throw new Error(label + " dry run: " + j(r.result, 600));
  const addr = typeof r.result.value.addr === "string" ? r.result.value.addr : r.result.value.addr.asHex();
  const tx = api.tx.Revive.instantiate_with_code({ value: 0n, weight_limit: { ref_time: r.weight_required.ref_time * 2n, proof_size: r.weight_required.proof_size * 2n }, storage_deposit_limit: 10n ** 13n, code, data: new Uint8Array(), salt: undefined });
  const s = await send(tx, alice.signer);
  if (!s.ok) throw new Error(label + " failed: " + s.err);
  console.log(label, "deployed in block", s.block, "at", addr, "storage deposit", j(r.storage_deposit));
  return { addr: addr as `0x${string}`, block: s.block };
}
const marketCtor = [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "tuple[]", components: [{ name: "upTo", type: "uint128" }, { name: "bps", type: "uint16" }] }, { type: "uint128" }];
const real = await deploy(art.bytecode, marketCtor, [alice.h160, K.registrar, K.nameEscrow, K.registry, USDC, charlie.h160, TIERS, U], "DotnsMarket v4 (real dotNS)");
// Reuse the TEST-ONLY mocks of v3 (stateless per token id).
const C3 = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci3.json", "utf8"));
const escrow = { addr: C3.mockEscrow }, registrar = { addr: C3.mockRegistrar }, registry = { addr: C3.mockRegistry };
const mock = await deploy(art.bytecode, marketCtor, [alice.h160, registrar.addr, escrow.addr, registry.addr, USDC, charlie.h160, TIERS, U], "DotnsMarket v4 (mocks)");
fs.writeFileSync("/tmp/dd-signer/market-vrci4.json", JSON.stringify({ market: real.addr, block: real.block, mockMarket: mock.addr, mockEscrow: escrow.addr, mockRegistrar: registrar.addr, mockRegistry: registry.addr, owner: alice.h160, feeRecipient: charlie.h160, tiers: TIERS.map((t) => ({ upTo: t.upTo.toString(), bps: t.bps })), minPrice: U.toString(), version: 4 }, null, 1));
process.exit(0);
