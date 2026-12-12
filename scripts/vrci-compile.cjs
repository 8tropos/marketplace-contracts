// Compile contracts/vrci/DotnsMarket.sol with solc-js 0.8.19 like the repo foundry.toml (via-IR, 200 runs, paris). Usage: node vrci-compile.cjs <repo root>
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
  "contracts/vrci/DotnsMarket.sol": { content: fs.readFileSync(path.join(ROOT, "contracts/vrci/DotnsMarket.sol"), "utf8") },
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
const m = out.contracts["contracts/vrci/DotnsMarket.sol"]["DotnsMarket"];
fs.writeFileSync(path.join(__dirname, "artifacts-vrci.json"), JSON.stringify({
  DotnsMarket: { abi: m.abi, bytecode: "0x" + m.evm.bytecode.object, storage: m.storageLayout.storage.map((s) => [s.label, s.slot, s.offset]) },
}, null, 1));
console.log("solc", solc.version(), "DotnsMarket", m.evm.deployedBytecode.object.length / 2, "bytes");
for (const e of out.errors || []) if (e.severity === "warning") console.log(e.formattedMessage);
