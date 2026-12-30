// Compile NameRent, NameLink and NameWeb like the other VRCI contracts (solc 0.8.19, via-IR, paris). Usage: node compile.cjs <repo> <out.json> [extra.sol ...]
const fs=require("fs"),path=require("path"),solc=require("/tmp/solc-019/node_modules/solc");
const [repo,out,...extra]=process.argv.slice(2);const files=["contracts/vrci/NameLink.sol","contracts/vrci/NameRent.sol","contracts/vrci/NameWeb.sol",...extra];
const r=JSON.parse(solc.compile(JSON.stringify({language:"Solidity",sources:Object.fromEntries(files.map(f=>[f,{content:fs.readFileSync(path.join(repo,f),"utf8")}])),settings:{optimizer:{enabled:true,runs:1},viaIR:true,evmVersion:"paris",outputSelection:{"*":{"*":["abi","evm.bytecode.object","evm.deployedBytecode.object"]}}}})));
for(const e of r.errors||[])console.log(e.formattedMessage);
if((r.errors||[]).some(e=>e.severity==="error"))process.exit(1);
const o={};for(const f in r.contracts)for(const n in r.contracts[f]){const m=r.contracts[f][n];if(!m.evm.bytecode.object)continue;o[n]={abi:m.abi,bytecode:"0x"+m.evm.bytecode.object};console.log(n,m.evm.deployedBytecode.object.length/2,"bytes")}
fs.writeFileSync(out,JSON.stringify(o));
