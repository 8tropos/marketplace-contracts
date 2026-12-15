import { pc } from "./lib.mts";
import fs from "node:fs";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci5.json","utf8")).DotnsMarket;
const init: string = (art.bytecode.object ?? art.bytecode).replace(/^0x/,"");
const code: string = (await pc.getCode({ address: "0xd9da4cf1878b0ef72b3c87c7ed000fb93ed36978" })).replace(/^0x/,"");
const start = init.indexOf(code.slice(0, 120));
console.log("runtime bytes", code.length/2, "found in init at", start/2);
let diff = 0, runs: number[] = [];
for (let i = 0; i < code.length; i += 2) { if (init.slice(start+i, start+i+2) !== code.slice(i, i+2)) { diff++; if (!runs.length || runs[runs.length-1] !== i/2-1) runs.push(i/2); else runs[runs.length-1]=i/2; } }
console.log("differing bytes", diff);
// show the differing segments (should be immutables: registrar, escrow, registry addresses)
const segs: string[] = []; let s=-1;
for (let i = 0; i <= code.length; i += 2) { const d = i<code.length && init.slice(start+i,start+i+2)!==code.slice(i,i+2); if (d && s<0) s=i; if (!d && s>=0) { segs.push(code.slice(s,i)); s=-1; } }
console.log(segs);
process.exit(0);
