// Paseo only, public dev accounts, through the app's own builders: buyer's address + primary name in the sale batch,
// and rollback when the sale is cancelled before it goes through.
import * as M from "/var/lib/openbot/OpenBot/Shared/vrci-domains/app/src/dotns/market.ts";
import { acct, send, pc, K, nftAbi, tokenIdOf, viem, rcall, api } from "/tmp/dd-signer/lib.mts";
const alice = acct("//Alice"), bob = acct("//Bob");
const results: string[] = [];
const rec = (ok: boolean, l: string) => { const x = `${ok ? "PASS" : "FAIL"} ${l}`; results.push(x); console.log(x); };
const L = "vrcitest-lzcxxc"; const tid = await tokenIdOf(L); const node = viem.toHex(tid, { size: 32 });
const R = await M.dotnsResolvers("paseo");
const regA = viem.parseAbi(["function resolver(bytes32) view returns (address)", "function setResolver(bytes32,address)"]);
const resA = viem.parseAbi(["function addressOf(bytes32) view returns (address)"]);
const owner = async () => (await pc.readContract({ address: K.registrar, abi: nftAbi, functionName: "ownerOf", args: [tid] })) as string;
const rd = async () => ({ owner: await owner(), resolver: await pc.readContract({ address: K.registry, abi: regA, functionName: "resolver", args: [node] }), addr: await pc.readContract({ address: R.address, abi: resA, functionName: "addressOf", args: [node] }), pa: await M.primaryNameOf("paseo", alice.h160), pb: await M.primaryNameOf("paseo", bob.h160) });
const who = (a: string) => a === alice.h160 ? "Alice" : a === bob.h160 ? "Bob" : a;
const day = () => Math.floor(Date.now() / 1000) + 86400 * 3;
async function step(label: string, w: any, build: () => Promise<any>) { const p = await build(); const r = await send(p.tx, w.signer); rec(!!r.ok, `${label} (block ${r.block}) ${r.err ?? ""}`); return r.ok; }
let s0 = await rd();
console.log("start", who(s0.owner), "resolver", s0.resolver === R.address ? "DotnsResolver" : s0.resolver, "addr", who(s0.addr), "primary Alice/Bob", s0.pa, "/", s0.pb, "pointsTo", JSON.stringify(await M.pointsToOf("paseo", tid)));
// G1-G2: listing. Bob (seller) has an address record pointing to himself and the name as primary name.
let s = await M.loadMarket("paseo", true);
await step("G1 Bob lists lzcxxc for 1 USDC", bob, () => M.buildListing("paseo", bob.ss58, L, M.parseToken("1")!, day()));
s = await M.loadMarket("paseo", true);
const lst = M.forName(s, L).listing!;
await step("G2 Alice buys with 'make primary name' (approve, accept, setAddress(Alice), claimReverseRecord)", alice, () => M.buildBuy("paseo", alice.ss58, s, lst, { primary: true }));
let x = await rd();
rec(x.owner === alice.h160 && x.addr === alice.h160 && x.pa === L + ".paseo", `G2b owner ${who(x.owner)}, address record ${who(x.addr)}, Alice's primary name "${x.pa}"`);
console.log(`     Bob's primary name after the sale: "${x.pb}"`);
// G3-G5: offer, cancelled before the owner's signature lands -> nothing may change.
s = await M.loadMarket("paseo", true);
await step("G3 Bob offers 1 USDC on lzcxxc", bob, () => M.buildOffer("paseo", bob.ss58, s, L, M.parseToken("1")!, day()));
s = await M.loadMarket("paseo", true);
let off = M.inboxOf(s, alice.h160).find((r) => r.label === L)!;
const prepared = await M.buildAcceptOffer("paseo", alice.ss58, off);
console.log("     Alice prepared the accept batch with", prepared.calls, "calls (incl. setAddress(Bob))");
await step("G4 Bob withdraws his offer before Alice's signature lands", bob, () => M.buildCancel("paseo", bob.ss58, s, off));
const late = await send(prepared.tx, alice.signer);
x = await rd();
rec(!late.ok && x.owner === alice.h160 && x.addr === alice.h160, `G5 Alice's late accept fails (${late.ok ? "went through!" : "refused"}) and everything is rolled back: owner ${who(x.owner)}, address record ${who(x.addr)}`);
// G6-G7: offer accepted -> the seller's batch points the name to the bidder before the sale.
s = await M.loadMarket("paseo", true);
await step("G6 Bob offers again, 1 USDC", bob, () => M.buildOffer("paseo", bob.ss58, s, L, M.parseToken("1")!, day()));
s = await M.loadMarket("paseo", true);
off = M.inboxOf(s, alice.h160).find((r) => r.label === L)!;
await step("G7 Alice accepts (setAddress(Bob), approve, accept)", alice, () => M.buildAcceptOffer("paseo", alice.ss58, off));
x = await rd();
rec(x.owner === bob.h160 && x.addr === bob.h160, `G7b owner ${who(x.owner)}, address record ${who(x.addr)}`);
console.log(`     Alice's primary name after selling: "${x.pa}"`);
// G8-G9: custom resolver set by the seller -> buyer's batch moves it back to the dotNS resolver with the buyer's address.
const cr = await rcall(bob, K.registry, viem.encodeFunctionData({ abi: regA, functionName: "setResolver", args: [node, K.contentResolver] }));
const r8 = await send(cr.tx, bob.signer); rec(!!r8.ok, `G8 Bob points lzcxxc to another resolver (${JSON.stringify(await M.pointsToOf("paseo", tid))})`);
s = await M.loadMarket("paseo", true);
await step("G9a Bob lists lzcxxc for 1 USDC", bob, () => M.buildListing("paseo", bob.ss58, L, M.parseToken("1")!, day()));
s = await M.loadMarket("paseo", true);
const l2 = M.forName(s, L).listing!;
await step("G9b Alice buys without primary name (approve, accept, setResolver, setAddress(Alice))", alice, () => M.buildBuy("paseo", alice.ss58, s, l2));
x = await rd();
rec(x.owner === alice.h160 && x.resolver === R.address && x.addr === alice.h160, `G9c owner ${who(x.owner)}, resolver ${x.resolver === R.address ? "DotnsResolver" : x.resolver}, address record ${who(x.addr)}`);
// G10: default name (no record) -> no extra calls.
const plain = "vrcitest-xbxkyx";
rec(JSON.stringify(await M.pointsToOf("paseo", await tokenIdOf(plain))) === '{"kind":"owner","record":null}', `G10 ${plain} has no address record: the name follows its owner, so no extra step`);
console.log("\n" + results.join("\n"));
process.exit(0);
