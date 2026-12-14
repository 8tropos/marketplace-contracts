import { viem, view, K, acct, tokenIdOf } from "/tmp/dd-signer/lib.mts";
const abi = viem.parseAbi(["function quoteTransferFee(uint256 tokenId, address to) view returns (uint256)"]);
const alice = acct("//Alice"), bob = acct("//Bob");
for (const n of ["vrcitest-dwccll", "vrcitest-lzcxxc", "vrcitest-xbxkyx", "vrcitest-zarxxx"]) {
  const id = await tokenIdOf(n);
  for (const [w, to] of [["Alice", alice.h160], ["Bob", bob.h160], ["dEaD", "0x000000000000000000000000000000000000dEaD"]] as const) {
    try { console.log(n, "→", w, (await view(abi, K.registrar, "quoteTransferFee", [id, to])).toString()); } catch (e: any) { console.log(n, "→", w, "error", e.message.slice(0, 120)); }
  }
}
process.exit(0);
