import { pc, K, viem, tokenIdOf, readC } from "/var/lib/openbot/OpenBot/Shared/vrci-domains/market/tests/lib.mts";
const preg = viem.parseAbi(["function get(bytes32) view returns (address)"]);
const reg = viem.parseAbi(["function resolver(bytes32) view returns (address)", "function owner(bytes32) view returns (address)"]);
const res = viem.parseAbi(["function addressOf(bytes32) view returns (address)", "function version() view returns (string)"]);
const key = (s: string) => viem.stringToHex(s, { size: 32 });
const R = await readC(preg, K.protocolRegistry, "get", [key("resolver")]);
const RR = await readC(preg, K.protocolRegistry, "get", [key("reverseResolver")]).catch(()=>"?");
console.log("DOTNS_RESOLVER", R, "reverse", RR, "content", K.contentResolver);
console.log("version", await readC(res, R, "version").catch((e:any)=>"err"));
for (const l of ["vrcitest-xbxkyx","vrcitest-zarxxx","vrcitest-dwccll","vrcitest-lzcxxc"]) {
  const node = viem.toHex(await tokenIdOf(l), { size: 32 });
  const o = await readC(reg, K.registry, "owner", [node]); const r = await readC(reg, K.registry, "resolver", [node]);
  const a = await readC(res, R, "addressOf", [node]).catch(()=>"err");
  console.log(l, "owner", o, "resolver", r, r.toLowerCase()===R.toLowerCase()?"(=DotnsResolver)":"", "addr", a);
}
process.exit(0);
