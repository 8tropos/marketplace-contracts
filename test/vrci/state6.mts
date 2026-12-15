import { view, viem, USDC } from "./lib.mts";
import fs from "node:fs";
const abi = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci6.json","utf8")).DotnsMarket.abi;
const M = "0xb583321c131421913598eaef195e33a0945c90c0", DOTUSD = "0x00001ec100000000000000000000000001200000";
for (const [f, a] of [["owner", []], ["feeRecipient", []], ["paused", []], ["nextRequestId", []], ["minPrice", []], ["currencyAllowed", [USDC]], ["currencyAllowed", [DOTUSD]], ["feeFor", [1_000_000n]], ["feeRecipientOf", [0n]]] as any) console.log(f, String(await view(abi, M, f, a)));
process.exit(0);
