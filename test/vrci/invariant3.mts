import { pc, view } from "./lib.mts";
import fs from "node:fs";
const abi = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci.json","utf8")).DotnsMarket.abi;
const M = "0xab0bf1a419c1224395e184e62f13b12895bd02d7";
const n = await view(abi, M, "nextRequestId");
let sum = 0n; const open: string[] = [];
for (let i = 0n; i < BigInt(n); i++) { const r: any = await view(abi, M, "getRequest", [i]); if (r.creator !== "0x0000000000000000000000000000000000000000") { sum += BigInt(r.held); open.push(`#${i} ${r.isListing?"listing":"offer"} held=${r.held}`); } }
const bal = await pc.getBalance({ address: M });
console.log({ nextRequestId: n.toString(), open, sumHeldWei: sum.toString(), balanceWei: bal.toString(), equal: sum === bal });
process.exit(0);
