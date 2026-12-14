import { viem, K, view, tokenIdOf, j } from "./lib.mts";
const abi = viem.parseAbi(["struct P { address recipient; address asset; uint256 amount; uint64 withdrawAvailableAt; bool released; bool claimed; uint64 redeemableUntil; }", "function getReleasePosition(uint256 tokenId) view returns (P position)"]);
for (const n of ["vrcitest-lzcxxc", "vrcitest-zarxxx", "vrcitest-dwccll", "vrcitest-xbxkyx"]) {
  console.log(n, j(await view(abi, K.nameEscrow, "getReleasePosition", [await tokenIdOf(n)])));
}
process.exit(0);
