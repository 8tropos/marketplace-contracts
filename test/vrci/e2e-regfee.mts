// Registration service fee on Paseo. PUBLIC dev accounts //Alice and //Bob only. Paseo only.
class MemStorage { map = new Map<string, string>(); getItem(k: string) { return this.map.get(k) ?? null; } setItem(k: string, v: string) { this.map.set(k, v); } removeItem(k: string) { this.map.delete(k); } clear() { this.map.clear(); } }
(globalThis as any).localStorage = new MemStorage();
(globalThis as any).dispatchEvent = () => true;
let q: Promise<unknown> = Promise.resolve();
Object.defineProperty(globalThis.navigator, "locks", { value: { request: (_n: string, _o: unknown, fn: () => Promise<unknown>) => { const r = q.then(fn); q = r.catch(() => {}); return r; } } });
const APP = process.env.APP!;
const R = await import(`${APP}/src/dotns/register.ts`);
const { acct, api, AT } = await import("/tmp/dd-signer/lib.mts");
import { writeFileSync } from "node:fs";
const alice = acct("//Alice"), bob = acct("//Bob");
const FEES = "1GtfmyRaDztBm7HT3GYYqTDJHcC6rux7tu5gsdCp8MohXeA";
const inj = (a: any) => ({ address: a.ss58, txCreator: a.signer, polkadotSigner: a.signer }) as any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const out: string[] = [];
const rec = (ok: boolean, l: string) => { const x = `${ok ? "PASS" : "FAIL"} ${l}`; out.push(x); console.log(x); };
const info = (l: string) => { out.push("     " + l); console.log("     " + l); };
const usdcOf = async (a: string) => ((await api.query.Assets.Account.getValue(1337, a, AT)) as any)?.balance ?? 0n;
const freeOf = async (a: string) => (await api.query.System.Account.getValue(a, AT)).data.free as bigint;
const pas = (v: bigint) => (Number(v) / 1e10).toFixed(4) + " PAS";
info(`Build under test: 221a556 (clean copy), ${new Date().toISOString()}`);
const rnd = () => Array.from({ length: 6 }, () => "abcdefghijkmnpqrstuvwxyz"[Math.floor(Math.random() * 24)]).join("");
try {
  const labels = ["vrcifee-" + rnd(), "vrcifee-" + rnd()];
  info(`Test names (15 characters): ${labels.join(", ")}`);
  let items = await R.prepareItems("paseo", alice.ss58, labels);
  const s1: any = await R.signAndSend(await R.buildCommitBatch("paseo", alice.ss58, items), inj(alice), () => {});
  info(`step 1 (both names): final in block ${s1.block}`);
  for (let i = 0; i < 30; i++) { if ((await R.commitState("paseo", items)).ready) break; await sleep(2000); }

  // 0. Without a fee choice the app refuses to build step 2.
  let threw = "";
  try { await R.buildRegisterBatch("paseo", alice.ss58, [items[0]], null); } catch (e: any) { threw = e.message; }
  rec(/service fee/.test(threw), `no fee choice -> refused: "${threw}"`);

  // 1. USDC fee.
  const qU = await R.quoteFee("paseo", "usdc");
  const [aU0, fU0, fN0] = [await usdcOf(alice.ss58), await usdcOf(FEES), await freeOf(FEES)];
  const pU = await R.buildRegisterBatch("paseo", alice.ss58, [items[0]], qU);
  rec(pU.serviceFee?.total === 20_000_000n && pU.serviceFee?.payTo === FEES && pU.count === 1, `USDC batch: fee ${R.formatUsdc(pU.serviceFee?.total ?? 0n)} to Fees address, 1 name`);
  const sU: any = await R.signAndSend(pU, inj(alice), () => {});
  const [aU1, fU1, fN1] = [await usdcOf(alice.ss58), await usdcOf(FEES), await freeOf(FEES)];
  rec((await R.ownedFlags("paseo", [items[0]]))[0] === "yes", `USDC: ${labels[0]} registered, block ${sU.block}`);
  rec(aU0 - aU1 === 20_000_000n, `USDC: Alice paid ${R.formatUsdc(aU0 - aU1)} (was ${R.formatUsdc(aU0)}, now ${R.formatUsdc(aU1)})`);
  rec(fU1 - fU0 === 20_000_000n, `USDC: Fees address received ${R.formatUsdc(fU1 - fU0)} (now ${R.formatUsdc(fU1)})`);
  rec(fN1 === fN0, `USDC: Fees PAS balance unchanged (${pas(fN1)})`);

  // 2. PAS fee at the CoinGecko price.
  const qN = await R.quoteFee("paseo", "native");
  if (!qN) { rec(false, "PAS: no CoinGecko price available"); } else {
    info(`PAS: CoinGecko 1 DOT = ${qN.rate} USD at ${new Date(qN.rateAt!).toLocaleTimeString("nl-BE", { timeZone: "Europe/Brussels" })} Brussel -> ${pas(qN.perName)} per name`);
    const pN = await R.buildRegisterBatch("paseo", alice.ss58, [items[1]], qN);
    const sN: any = await R.signAndSend(pN, inj(alice), () => {});
    const [aU2, fU2, fN2] = [await usdcOf(alice.ss58), await usdcOf(FEES), await freeOf(FEES)];
    rec((await R.ownedFlags("paseo", [items[1]]))[0] === "yes", `PAS: ${labels[1]} registered, block ${sN.block}`);
    rec(fN2 - fN1 === qN.perName, `PAS: Fees address received ${pas(fN2 - fN1)} (expected ${pas(qN.perName)})`);
    rec(aU2 === aU1 && fU2 === fU1, `PAS: no USDC moved`);
    rec(qN.perName * BigInt(Math.round(qN.rate! * 1e6)) >= 20_000_000n * 10n ** 10n, `PAS: amount is worth at least 20 USD at that price`);
  }

  // 3. Bob has too little USDC: the dry run stops it before signing; nothing is sent.
  const bU0 = await usdcOf(bob.ss58);
  info(`Bob has ${R.formatUsdc(bU0)}`);
  const bl = ["vrcifee-" + rnd()];
  let bItems = await R.prepareItems("paseo", bob.ss58, bl);
  await R.signAndSend(await R.buildCommitBatch("paseo", bob.ss58, bItems), inj(bob), () => {});
  for (let i = 0; i < 30; i++) { if ((await R.commitState("paseo", bItems)).ready) break; await sleep(2000); }
  const bN0 = await freeOf(bob.ss58);
  let bErr = "";
  try { await R.buildRegisterBatch("paseo", bob.ss58, bItems, await R.quoteFee("paseo", "usdc")); } catch (e: any) { bErr = e.message; }
  rec(/Not enough USDC for the service fee/.test(bErr), `Bob, too little USDC: stopped before signing: "${bErr.split("\n")[0]}"`);
  rec((await usdcOf(bob.ss58)) === bU0 && (await freeOf(bob.ss58)) === bN0 && (await R.ownedFlags("paseo", bItems))[0] !== "yes", `Bob: no name, no USDC and no PAS spent`);
  // Bob can still choose PAS.
  const qB = await R.quoteFee("paseo", "native");
  if (qB) {
    const pB = await R.buildRegisterBatch("paseo", bob.ss58, bItems, qB);
    rec(pB.serviceFee?.currency === "native", `Bob: same name with the PAS fee passes the dry run (not sent)`);
  }
} catch (e: any) { rec(false, `stopped: ${e.message}`); }
writeFileSync("/tmp/dd-signer/e2e-regfee-result.txt", out.join("\n") + "\n");
process.exit(0);
