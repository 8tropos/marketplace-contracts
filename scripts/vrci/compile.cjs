// Compile SequenceMarket + ERC1967Proxy exactly like the repo's foundry.toml (solc 0.8.19, via_ir, 200 runs).
const fs = require("fs");
const path = require("path");
const solc = require("solc");
const ROOT = process.argv[2]; // repo root
const remap = fs.readFileSync(path.join(ROOT, "remappings.txt"), "utf8").trim().split("\n").map((l) => l.split("="));
function resolve(p) {
  for (const [from, to] of remap) if (p.startsWith(from)) return path.join(ROOT, to + p.slice(from.length));
  return path.join(ROOT, p);
}
const entry = {
  "contracts/SequenceMarket.sol": { content: fs.readFileSync(path.join(ROOT, "contracts/SequenceMarket.sol"), "utf8") },
  "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol": { content: fs.readFileSync(resolve("@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol"), "utf8") },
};
const input = {
  language: "Solidity",
  sources: entry,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: "paris",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "storageLayout"] } },
  },
};
function findImports(p) {
  try { return { contents: fs.readFileSync(resolve(p), "utf8") }; } catch (e) { return { error: "not found " + p }; }
}
const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errs = (out.errors || []).filter((e) => e.severity === "error");
for (const e of out.errors || []) if (e.severity === "error") console.error(e.formattedMessage);
if (errs.length) process.exit(1);
const pick = (file, name) => out.contracts[file][name];
const m = pick("contracts/SequenceMarket.sol", "SequenceMarket");
const p = pick("@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol", "ERC1967Proxy");
fs.writeFileSync(path.join(__dirname, "artifacts.json"), JSON.stringify({
  SequenceMarket: { abi: m.abi, bytecode: "0x" + m.evm.bytecode.object, storage: m.storageLayout.storage.map((s) => [s.label, s.slot, s.offset]) },
  ERC1967Proxy: { abi: p.abi, bytecode: "0x" + p.evm.bytecode.object },
}, null, 1));
console.log("solc", solc.version(), "market", m.evm.deployedBytecode.object.length / 2, "bytes; proxy", p.evm.deployedBytecode.object.length / 2, "bytes");
console.log("warnings:", (out.errors || []).filter((e) => e.severity === "warning").length);
