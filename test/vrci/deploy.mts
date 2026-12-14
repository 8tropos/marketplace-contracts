// Deploy SequenceMarket (implementation) + ERC1967Proxy(initialize(owner)) on Paseo with //Alice. Paseo only.
import fs from "node:fs";
import { api, AT, j, viem, acct, send } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts.json", "utf8"));
const alice = acct("//Alice");
async function deploy(name: string, code: `0x${string}`, data: `0x${string}`) {
  const r: any = await api.apis.ReviveApi.instantiate(alice.ss58, 0n, undefined, undefined, { type: "Upload", value: viem.hexToBytes(code) }, viem.hexToBytes(data), undefined, AT);
  if (!r.result.success || (r.result.value.result.flags & 1)) throw new Error(name + " dry run: " + j(r.result, 400));
  const addr = typeof r.result.value.addr === "string" ? r.result.value.addr : r.result.value.addr.asHex();
  console.log(name, "dry ok, address", addr, "deposit", j(r.storage_deposit));
  const tx = api.tx.Revive.instantiate_with_code({ value: 0n, weight_limit: { ref_time: r.weight_required.ref_time * 2n, proof_size: r.weight_required.proof_size * 2n }, storage_deposit_limit: 10n ** 13n, code: viem.hexToBytes(code), data: viem.hexToBytes(data), salt: undefined });
  const s = await send(tx, alice.signer);
  if (!s.ok) throw new Error(name + " failed: " + s.err);
  console.log(name, "deployed in block", s.block);
  return addr as `0x${string}`;
}
const impl = (process.argv[2] as `0x${string}`) ?? await deploy("SequenceMarket implementation", art.SequenceMarket.bytecode, "0x");
const init = viem.encodeFunctionData({ abi: art.SequenceMarket.abi, functionName: "initialize", args: [alice.h160] });
const ctor = viem.encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [impl, init]);
// EVM bytecode: constructor arguments go after the code, data stays empty.
const proxy = await deploy("ERC1967Proxy (market)", (art.ERC1967Proxy.bytecode + ctor.slice(2)) as `0x${string}`, "0x");
fs.writeFileSync("/tmp/dd-signer/market.json", JSON.stringify({ impl, proxy, owner: alice.h160 }, null, 1));
console.log("market =", proxy);
process.exit(0);
