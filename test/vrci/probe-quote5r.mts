import fs from "node:fs";
import { acct, rcall, K, viem, tokenIdOf, view, setErrAbi } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-vrci5.json", "utf8")).DotnsMarket; setErrAbi(art.abi);
const C5 = JSON.parse(fs.readFileSync("/tmp/dd-signer/market-vrci5.json", "utf8"));
const alice = acct("//Alice"), bob = acct("//Bob");
const abi = viem.parseAbi(["function quoteTransferFee(uint256,address) view returns (uint256)"]);
const X = await tokenIdOf("vrcifee-hssjdv");
for (const to of ["0x0000000000000000000000000000000000000000", bob.h160]) {
  const r = await rcall(alice, K.registrar, viem.encodeFunctionData({ abi, functionName: "quoteTransferFee", args: [X, to] }));
  console.log("RES registrar quote to", to.slice(0, 8), r.ok, r.ret?.slice(0, 80));
}
const rA = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts-mocks.json", "utf8")).MockRegistrar.abi;
console.log("RES quoteMode", await view(rA, C5.mockRegistrar, "quoteMode", []));
const r2 = await rcall(alice, C5.mockMarket, viem.encodeFunctionData({ abi: art.abi, functionName: "transferFeeOf", args: [1n, bob.h160] }));
console.log("RES mock transferFeeOf", r2.ok, r2.ret, r2.why);
process.exit(0);
