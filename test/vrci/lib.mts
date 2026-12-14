// Shared helpers for Paseo tests with the PUBLIC dev accounts (//Alice, //Bob, //Charlie). Paseo only.
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import { DEV_PHRASE, entropyToMiniSecret, mnemonicToEntropy } from "@polkadot-labs/hdkd-helpers";
export const APP = "/var/lib/openbot/OpenBot/Shared/vrci-domains/app";
const { getTxCreator } = await import(`${APP}/node_modules/polkadot-api/dist/reexports/tx-creator.js`);
export const { Enum, Binary } = await import(`${APP}/node_modules/polkadot-api/dist/src/index.js`) as any;
export const viem: any = await import(`${APP}/node_modules/viem/_esm/index.js`);
export const C: any = await import(`${APP}/src/dotns/chain.ts`);
export const L: any = await import(`${APP}/src/dotns/lookup.ts`);
export const N: any = await import(`${APP}/src/dotns/names.ts`);
export const A: any = await import(`${APP}/src/dotns/address.ts`);
export const NET: any = await import(`${APP}/src/dotns/networks.ts`);
const derive = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(DEV_PHRASE)));
export const acct = (p: string) => { const kp = derive(p); const ss58 = A.toSs58(kp.publicKey); return { name: p, ss58, h160: A.parseAddress(ss58)!.h160 as `0x${string}`, signer: getTxCreator(kp.publicKey, "Sr25519", kp.sign) }; };
export const api: any = C.papi("paseo").getUnsafeApi();
export const AT = { at: "best" };
export const K = NET.NETWORKS.paseo.contracts;
export const USDC = "0x0000053900000000000000000000000001200000" as const;
export const pc: any = L.publicClient("paseo");
export const j = (x: any, n = 600) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? viem.bytesToHex(v) : v?.asHex ? v.asHex() : v)).slice(0, n);
const hx = (b: any) => (typeof b === "string" ? b : b?.asHex ? b.asHex() : viem.bytesToHex(b));

/** Dry-run + build a Revive.call. Returns ok/why/returned data and the extrinsic. */
export async function rcall(from: any, dest: string, data: `0x${string}`, value = 0n) {
  const r: any = await api.apis.ReviveApi.call(from.ss58, dest.toLowerCase(), value, undefined, undefined, viem.hexToBytes(data), AT);
  const ok = r.result.success && (r.result.value.flags & 1) === 0;
  const ret = r.result.success ? hx(r.result.value.data) : null;
  const tx = api.tx.Revive.call({ dest: dest.toLowerCase(), value, weight_limit: { ref_time: r.weight_required.ref_time * 2n, proof_size: r.weight_required.proof_size * 2n }, storage_deposit_limit: 10n ** 13n, data: viem.hexToBytes(data) });
  return { ok, why: ok ? "" : decodeErr(ret) ?? j(r.result.value, 300), ret, tx };
}
let ERR_ABI: any[] = [];
export function setErrAbi(abi: any[]) { ERR_ABI = abi; }
function decodeErr(ret: string | null) {
  if (!ret || ret === "0x") return null;
  try { const e = viem.decodeErrorResult({ abi: [...ERR_ABI, { type: "error", name: "Error", inputs: [{ type: "string", name: "m" }] }], data: ret }); return `${e.errorName}(${j(e.args ?? [], 200)})`; } catch { return "revert " + ret.slice(0, 74); }
}
export function send(tx: any, s: any): Promise<{ ok: boolean; block?: number; err?: string; events?: any[] }> {
  return new Promise((res, rej) => { let d = false; const sub = tx.createSubmitAndWatch(s).subscribe({ next: (ev: any) => { if (!d && ev.type === "inBestBlock") { d = true; setTimeout(() => sub.unsubscribe(), 0); res({ ok: ev.ok, block: ev.block?.number, err: ev.ok ? undefined : j(ev.dispatchError), events: ev.events }); } }, error: rej }); });
}
/** Dry-run (and send when it passes) a contract call. Throws when the dry run fails and `expectFail` is not set. */
export async function exec(from: any, dest: string, data: `0x${string}`, label: string, value = 0n) {
  const r = await rcall(from, dest, data, value);
  if (!r.ok) throw new Error(`${label}: dry run fails: ${r.why}`);
  const s = await send(r.tx, from.signer);
  if (!s.ok) throw new Error(`${label}: failed on chain: ${s.err}`);
  console.log(`  ✓ ${label} (block ${s.block})`);
  return s;
}
export async function readC(abi: any, address: string, functionName: string, args: any[] = []) {
  return pc.readContract({ address, abi, functionName, args, blockTag: "latest" });
}
export const usdcAbi = viem.parseAbi(["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "function transferFrom(address,address,uint256) returns (bool)"]);
export const nftAbi = viem.parseAbi(["function approve(address to, uint256 tokenId)", "function setApprovalForAll(address op, bool ok)", "function isApprovedForAll(address o, address op) view returns (bool)", "function getApproved(uint256 tokenId) view returns (address)", "function ownerOf(uint256 tokenId) view returns (address)", "function transferFrom(address from, address to, uint256 tokenId)"]);
export async function tokenIdOf(label: string) { const { tldNode } = await L.tldInfo("paseo"); return BigInt(N.domainNode(tldNode, label)); }
export const usdc = (n: number) => BigInt(Math.round(n * 1e6));
export const fmtU = (v: bigint) => (Number(v) / 1e6).toFixed(6);
/** Read a view function through a Revive dry run on the best block (fresher than the eth-rpc "latest"). */
export async function view(abi: any, dest: string, functionName: string, args: any[] = [], from: any = acct("//Alice")) {
  const r = await rcall(from, dest, viem.encodeFunctionData({ abi, functionName, args }));
  if (!r.ok) throw new Error(`view ${functionName}: ${r.why}`);
  return viem.decodeFunctionResult({ abi, functionName, data: r.ret });
}
