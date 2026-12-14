import { api, AT, acct, view, usdcAbi, USDC, fmtU, j } from "/tmp/dd-signer/lib.mts";
for (const p of ["//Alice", "//Bob", "//Charlie"]) {
  const a = acct(p);
  const nat = await api.apis.ReviveApi.balance(a.h160, AT);
  const [u] = [await view(usdcAbi, USDC, "balanceOf", [a.h160])];
  console.log(p, "native", j(nat), "usdc", fmtU(u as bigint));
}
process.exit(0);
