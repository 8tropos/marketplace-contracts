// Probe: what does the real Paseo dotNS registrar return for quoteTransferFee / an unknown selector? Read-only.
import { api, AT, acct, rcall, K, viem, tokenIdOf } from "/tmp/dd-signer/lib.mts";
const alice = acct("//Alice"), bob = acct("//Bob");
const abi = viem.parseAbi(["function quoteTransferFee(uint256,address) view returns (uint256)", "function isSoulbound(uint256) view returns (bool)", "function nope12345(uint256) view returns (uint256)"]);
const X = await tokenIdOf("vrcifee-hssjdv");
for (const [fn, args] of [["quoteTransferFee", [X, bob.h160]], ["isSoulbound", [X]], ["nope12345", [X]]] as any) {
  const r = await rcall(alice, K.registrar, viem.encodeFunctionData({ abi, functionName: fn, args }));
  console.log(fn, "ok=", r.ok, "ret=", r.ret, "why=", r.why.slice(0, 200));
}
console.log("registrar", K.registrar);
process.exit(0);
