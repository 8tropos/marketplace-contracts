// Read-only probe on Polkadot Hub: quoteTransferFee for a few existing names. Dry run only.
import { acct, viem, NET, C, L, N } from "/tmp/dd-signer/lib.mts";
const api: any = C.papi("polkadot").getUnsafeApi();
const reg = NET.NETWORKS.polkadot.contracts.registrar as string;
const alice = acct("//Alice");
const abi = viem.parseAbi(["function quoteTransferFee(uint256,address) view returns (uint256)", "function ownerOf(uint256) view returns (address)"]);
const { tldNode } = await L.tldInfo("polkadot");
for (const label of ["polkadot", "parity", "web3", "alice", "gavin", "kusama"]) {
  const id = BigInt(N.domainNode(tldNode, label));
  for (const fn of ["ownerOf", "quoteTransferFee"]) {
    const args = fn === "ownerOf" ? [id] : [id, alice.h160];
    const r: any = await api.apis.ReviveApi.call(alice.ss58, reg.toLowerCase(), 0n, undefined, undefined, viem.hexToBytes(viem.encodeFunctionData({ abi, functionName: fn, args })), { at: "best" });
    const v = r.result.value; const d = v?.data?.asHex ? v.data.asHex() : viem.bytesToHex(new Uint8Array(Object.values(v?.data ?? {}) as number[]));
    console.log("RES", label, fn, "flags", v?.flags, d.slice(0, 74));
  }
}
process.exit(0);
