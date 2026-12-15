// Read-only probe on Polkadot Hub: does the dotNS registrar have quoteTransferFee? Dry run only, nothing sent.
import { acct, viem, NET, C } from "/tmp/dd-signer/lib.mts";
const api: any = C.papi("polkadot").getUnsafeApi();
const reg = NET.NETWORKS.polkadot.contracts.registrar as string;
const alice = acct("//Alice");
const abi = viem.parseAbi(["function quoteTransferFee(uint256,address) view returns (uint256)", "function nope12345(uint256) view returns (uint256)"]);
for (const [fn, args] of [["quoteTransferFee", [1n, alice.h160]], ["nope12345", [1n]]] as any) {
  const r: any = await api.apis.ReviveApi.call(alice.ss58, reg.toLowerCase(), 0n, undefined, undefined, viem.hexToBytes(viem.encodeFunctionData({ abi, functionName: fn, args })), { at: "best" });
  const d = r.result.success ? r.result.value : r.result;
  console.log("RES", fn, JSON.stringify(d, (_k, v) => typeof v === "bigint" ? v.toString() : v?.asHex ? v.asHex() : v).slice(0, 200));
}
console.log("RES registrar", reg);
process.exit(0);
