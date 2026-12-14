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
  "contracts/vrci/mocks/DotnsMocks.sol": { content: fs.readFileSync(path.join(ROOT, "contracts/vrci/mocks/DotnsMocks.sol"), "utf8") },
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
const o = out.contracts["contracts/vrci/mocks/DotnsMocks.sol"];
const res = {};
for (const k of Object.keys(o)) res[k] = { abi: o[k].abi, bytecode: "0x" + o[k].evm.bytecode.object };
fs.writeFileSync(path.join(__dirname, "artifacts-mocks.json"), JSON.stringify(res, null, 1));
console.log("mocks", Object.keys(res).map((k) => k + " " + o[k].evm.deployedBytecode.object.length / 2).join(", "));
