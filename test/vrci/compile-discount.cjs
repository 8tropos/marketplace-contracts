// Compile contracts/vrci/DiscountList.sol like DotnsMarket (solc 0.8.19, via-IR, 200 runs, paris). Needs the npm package solc@0.8.19.
// Usage: node compile-discount.cjs <repo root> <output json>
const fs = require("fs"), path = require("path"), solc = require("solc");
const f = "contracts/vrci/DiscountList.sol";
const out = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources: { [f]: { content: fs.readFileSync(path.join(process.argv[2], f), "utf8") } },
  settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } } } })));
for (const e of out.errors || []) console.log(e.formattedMessage);
if ((out.errors || []).some((e) => e.severity === "error")) process.exit(1);
const m = out.contracts[f].DiscountList;
fs.writeFileSync(process.argv[3], JSON.stringify({ DiscountList: { abi: m.abi, bytecode: "0x" + m.evm.bytecode.object, deployed: "0x" + m.evm.deployedBytecode.object } }, null, 1));
console.log("solc", solc.version(), m.evm.deployedBytecode.object.length / 2, "bytes");
