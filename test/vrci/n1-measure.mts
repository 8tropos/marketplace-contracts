// N1 measurement (Paseo only, PUBLIC dev account //Alice): does the chain report the same validity end as the app asks?
// Uses this build's own code: MORTAL_PERIOD, windowEnd and checkSignedWindow from src/dotns/register.ts.
import fs from "node:fs";
import { acct, APP, C, Binary, j } from "/tmp/dd-signer/lib.mts";
const R: any = await import(`${APP}/src/dotns/register.ts`);
const alice = acct("//Alice");
const client: any = C.papi("paseo");
const api: any = client.getUnsafeApi();
const out: string[] = [];
const log = (s: string) => { out.push(s); console.log(s); };
const P = R.MORTAL_PERIOD as number;
log(`MORTAL_PERIOD ${P}`);
class Stop extends Error {}
// Same path as signAndSend: createSubmitAndWatch with a wrapped tx creator that sees the signed bytes before sending.
async function measure(label: string, at: { hash: string; number: number }, send: boolean) {
  const until = at.number + P;
  const tx = api.tx.System.remark({ remark: Binary.fromText(`vrci n1 ${label} ${Date.now()}`) });
  const base = alice.signer as unknown as (...a: unknown[]) => Promise<string | Uint8Array>;
  const guarded = Object.assign(async (...args: unknown[]) => {
    const signed = await base(...args);
    if (args[3]) return signed;
    const bytes = typeof signed === "string" ? Buffer.from(signed.slice(2), "hex") : signed;
    const [best] = await client.getBestBlocks();
    const v: any = await api.apis.TaggedTransactionQueue.validate_transaction({ type: "External", value: undefined }, R.extrinsicBody(bytes), best.hash, { at: best.hash });
    const longevity = BigInt(v.value.longevity);
    const end = R.windowEnd(best.number, longevity);
    log(`${label}: signed at block ${at.number}, asked end ${until}, best ${best.number}, chain longevity ${longevity}, chain end ${end} -> ${end === BigInt(until) ? "EQUAL" : "DIFFERENT by " + (end - BigInt(until))}`);
    let okExact = true; try { await R.checkSignedWindow("paseo", signed, until); } catch (e: any) { okExact = false; log(`  refused: ${e.message}`); }
    log(`  checkSignedWindow with the asked end: ${okExact ? "passes" : "REFUSES"}`);
    let refusedLonger = false; try { await R.checkSignedWindow("paseo", signed, until - 1); } catch { refusedLonger = true; }
    log(`  checkSignedWindow if the app had asked one block less (chain window 1 longer): ${refusedLonger ? "refuses (good)" : "PASSES (bad)"}`);
    let refusedShorter = false; try { await R.checkSignedWindow("paseo", signed, until + 1); } catch { refusedShorter = true; }
    log(`  checkSignedWindow if the app had asked one block more (chain window 1 shorter): ${refusedShorter ? "refuses" : "passes"}`);
    if (!send) throw new Stop("measured only");
    return signed;
  }, base);
  return await new Promise<any>((res, rej) => {
    let d = false;
    const sub = tx.createSubmitAndWatch(guarded, { mortality: { mortal: true, period: P, at } }).subscribe({
      next: (ev: any) => { if (!d && ev.type === "finalized") { d = true; setTimeout(() => sub.unsubscribe(), 0); res({ until, ev }); } },
      error: (e: any) => (e instanceof Stop || e?.message === "measured only" ? res({ until, ev: null }) : rej(e)),
    });
  });
}
const fin = await client.getFinalizedBlock();
const oldHash = await client._request("chain_getBlockHash", [fin.number - 40]);
await measure("B (anchor 40 blocks older, not sent)", { hash: oldHash, number: fin.number - 40 }, false);
const a = await measure("A (finalized block, as signAndSend, sent)", { hash: fin.hash, number: fin.number }, true);
log(`A sent: included in block ${a.ev.block.number} (ok ${a.ev.ok}); window [${fin.number}, ${a.until}) -> ${a.ev.block.number >= fin.number && a.ev.block.number < a.until ? "inside" : "OUTSIDE"}`);
fs.writeFileSync("/tmp/dd-n1/n1-result.txt", out.join("\n") + "\n");
process.exit(0);
