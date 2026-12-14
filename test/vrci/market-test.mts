// Paseo test of the Sequence Market with the PUBLIC dev accounts: Alice (market owner, seller), Bob (buyer), Charlie (stands in for the VRCI fee address).
import fs from "node:fs";
import { acct, viem, K, USDC, usdc, fmtU, view, exec, rcall, nftAbi, usdcAbi, tokenIdOf, setErrAbi, j, pc } from "/tmp/dd-signer/lib.mts";
const art = JSON.parse(fs.readFileSync("/tmp/dd-build/artifacts.json", "utf8"));
const M = JSON.parse(fs.readFileSync("/tmp/dd-signer/market.json", "utf8")).proxy as `0x${string}`;
const MA = art.SequenceMarket.abi; setErrAbi(MA);
const alice = acct("//Alice"), bob = acct("//Bob"), charlie = acct("//Charlie");
const REG = K.registrar as `0x${string}`;
const enc = (functionName: string, args: any[]) => viem.encodeFunctionData({ abi: MA, functionName, args });
const encN = (functionName: string, args: any[]) => viem.encodeFunctionData({ abi: nftAbi, functionName, args });
const encU = (functionName: string, args: any[]) => viem.encodeFunctionData({ abi: usdcAbi, functionName, args });
const bal = async (a: any) => (await view(usdcAbi, USDC, "balanceOf", [a.h160])) as bigint;
const owner = async (id: bigint) => ((await view(nftAbi, REG, "ownerOf", [id])) as string).toLowerCase();
const who = (h: string) => ({ [alice.h160.toLowerCase()]: "Alice", [bob.h160.toLowerCase()]: "Bob", [charlie.h160.toLowerCase()]: "Charlie" }[h.toLowerCase()] ?? h);
const snap = async () => { const [a, b, c] = await Promise.all([bal(alice), bal(bob), bal(charlie)]); return { a, b, c }; };
const diff = (x: any, y: any) => `Alice ${fmtU(y.a - x.a)}, Bob ${fmtU(y.b - x.b)}, Charlie ${fmtU(y.c - x.c)} USDC`;
const day = () => BigInt(Math.floor(Date.now() / 1000) + 86400);
const params = (isListing: boolean, tokenId: bigint, price: bigint, expiry = day()) => ({ isListing, isERC1155: false, tokenContract: REG, tokenId, quantity: 1n, expiry, currency: USDC, pricePerToken: price });
async function create(from: any, p: any, label: string) {
  const d = await rcall(from, M, enc("createRequest", [p]));
  if (!d.ok) throw new Error(label + ": " + d.why);
  const id = viem.decodeFunctionResult({ abi: MA, functionName: "createRequest", data: d.ret }) as bigint;
  await exec(from, M, enc("createRequest", [p]), `${label} (request #${id})`);
  return id;
}
async function expectFail(from: any, data: `0x${string}`, label: string, dest = M) {
  const r = await rcall(from, dest, data);
  console.log(r.ok ? `  ✗ UNEXPECTED: ${label} would succeed` : `  ✓ refused as expected: ${label} → ${r.why}`);
  return !r.ok;
}
const results: string[] = []; const ok = (t: string) => { results.push("PASS " + t); console.log("PASS", t); }; const bad = (t: string) => { results.push("FAIL " + t); console.log("FAIL", t); };

const dw = await tokenIdOf("vrcitest-dwccll"), lz = await tokenIdOf("vrcitest-lzcxxc"), xb = await tokenIdOf("vrcitest-xbxkyx");
console.log("market", M, "| owners: dwccll", who(await owner(dw)), "lzcxxc", who(await owner(lz)), "xbxkyx", who(await owner(xb)));

// T0 basics
console.log("\nT0 basics");
const o = await view(MA, M, "owner"); const roy = await view(MA, M, "getRoyaltyInfo", [REG, dw, usdc(10)]);
console.log("  owner", who(o as string), "royalty on dotNS (none set yet):", j(roy));
(o as string).toLowerCase() === alice.h160.toLowerCase() && (roy as any)[1] === 0n ? ok("T0 market owner = Alice, no royalty by default (dotNS has no ERC-2981)") : bad("T0");

// T1 USDC precompile transfer: Alice gives Bob 30 USDC
console.log("\nT1 USDC (precompile) transfer");
let s0 = await snap();
await exec(alice, USDC, encU("transfer", [bob.h160, usdc(30)]), "Alice transfers 30 USDC to Bob");
let s1 = await snap(); console.log("  ", diff(s0, s1));
s1.b - s0.b === usdc(30) ? ok("T1 USDC transfer through the precompile") : bad("T1");

// T2 listing + sale with a site fee (additionalFees) of 2.5 %
console.log("\nT2 listing: Alice sells vrcitest-dwccll for 10 USDC, site fee 0.25 USDC to Charlie");
await expectFail(alice, enc("createRequest", [params(true, dw, usdc(10))]), "listing without approving the market first");
await exec(alice, REG, encN("approve", [M, dw]), "Alice approves the market for this one name");
const L1 = await create(alice, params(true, dw, usdc(10)), "Alice lists for 10 USDC");
console.log("  isRequestValid:", j((await view(MA, M, "isRequestValid", [L1, 1n]) as any)[0]));
const accL1 = enc("acceptRequest", [L1, 1n, bob.h160, [usdc(0.25)], [charlie.h160]]);
await expectFail(bob, accL1, "Bob buys without approving USDC");
await exec(bob, USDC, encU("approve", [M, usdc(10.25)]), "Bob approves 10.25 USDC for the market");
s0 = await snap();
await exec(bob, M, accL1, "Bob accepts the listing (one signature)");
s1 = await snap(); console.log("  ", diff(s0, s1), "| new owner", who(await owner(dw)));
(await owner(dw)) === bob.h160.toLowerCase() && s1.a - s0.a === usdc(10) && s1.c - s0.c === usdc(0.25) && s0.b - s1.b === usdc(10.25) ? ok("T2 listing sale: name→Bob, 10→Alice, 0.25 fee→Charlie, in one transaction") : bad("T2");
(await expectFail(bob, accL1, "accept the same listing twice")) ? ok("T2b same listing cannot be bought twice") : bad("T2b");

// T3 offer on a name that is NOT for sale: Bob offers 5 USDC on Alice's vrcitest-lzcxxc
console.log("\nT3 offer: Bob bids 5 USDC on vrcitest-lzcxxc (not listed)");
await expectFail(bob, enc("createRequest", [params(false, lz, usdc(5))]), "offer without approving USDC");
await exec(bob, USDC, encU("approve", [M, usdc(5)]), "Bob approves 5 USDC for the market");
const O1 = await create(bob, params(false, lz, usdc(5)), "Bob makes an offer of 5 USDC");
const accO1 = enc("acceptRequest", [O1, 1n, alice.h160, [usdc(0.125)], [charlie.h160]]);
await expectFail(charlie, accO1, "Charlie (not the owner) accepts the offer");
await exec(alice, REG, encN("approve", [M, lz]), "Alice approves the market for this name");
s0 = await snap();
await exec(alice, M, accO1, "Alice accepts the offer (one signature)");
s1 = await snap(); console.log("  ", diff(s0, s1), "| new owner", who(await owner(lz)));
(await owner(lz)) === bob.h160.toLowerCase() && s0.b - s1.b === usdc(5) && s1.a - s0.a === usdc(4.875) && s1.c - s0.c === usdc(0.125) ? ok("T3 offer accepted: name→Bob, 4.875→Alice, 0.125 fee→Charlie, Bob paid exactly 5") : bad("T3");

// T4 enforced service fee through the owner-set royalty (2.5 %), buyer passes NO site fee
console.log("\nT4 enforced fee: owner sets 2.5 % on dotNS names; Bob sells vrcitest-dwccll to Alice for 8 USDC, no site fee passed");
await expectFail(bob, enc("setRoyaltyInfo", [REG, bob.h160, 250]), "Bob (not owner) sets the fee");
await exec(alice, M, enc("setRoyaltyInfo", [REG, charlie.h160, 250]), "owner sets 2.5 % for dotNS names → Charlie");
await exec(bob, REG, encN("approve", [M, dw]), "Bob approves the market for vrcitest-dwccll");
const L2 = await create(bob, params(true, dw, usdc(8)), "Bob lists for 8 USDC");
await exec(alice, USDC, encU("approve", [M, usdc(8)]), "Alice approves 8 USDC");
s0 = await snap();
await exec(alice, M, enc("acceptRequest", [L2, 1n, alice.h160, [], []]), "Alice buys, without any site fee");
s1 = await snap(); console.log("  ", diff(s0, s1), "| new owner", who(await owner(dw)));
s1.c - s0.c === usdc(0.2) && s1.b - s0.b === usdc(7.8) && s0.a - s1.a === usdc(8) ? ok("T4 fee enforced by the contract: 0.2 → Charlie even when the site fee is left out") : bad("T4");

// T5 cancel, stale listing, expiry
console.log("\nT5 cancel / stale / expiry (Bob's vrcitest-xbxkyx)");
await exec(bob, REG, encN("approve", [M, xb]), "Bob approves the market for vrcitest-xbxkyx");
const L3 = await create(bob, params(true, xb, usdc(3)), "Bob lists for 3 USDC");
await expectFail(charlie, enc("cancelRequest", [L3]), "Charlie cancels Bob's listing");
await exec(bob, M, enc("cancelRequest", [L3]), "Bob cancels");
const t5a = await expectFail(alice, enc("acceptRequest", [L3, 1n, alice.h160, [], []]), "buy a cancelled listing");
const L4 = await create(bob, params(true, xb, usdc(3)), "Bob lists again for 3 USDC");
await exec(bob, REG, encN("approve", ["0x0000000000000000000000000000000000000000", xb]), "Bob withdraws the market's approval");
const v4 = (await view(MA, M, "isRequestValid", [L4, 1n]) as any)[0];
console.log("  listing still stored, isRequestValid =", v4);
const t5b = await expectFail(alice, enc("acceptRequest", [L4, 1n, alice.h160, [], []]), "buy a listing whose approval was withdrawn");
await exec(bob, M, enc("cancelRequest", [L4]), "Bob cleans up the stale listing");
await exec(bob, REG, encN("approve", [M, xb]), "Bob approves again");
const L5 = await create(bob, params(true, xb, usdc(3), BigInt(Math.floor(Date.now() / 1000) + 30)), "Bob lists with a 30 s expiry");
await new Promise((r) => setTimeout(r, 45000));
const t5c = await expectFail(alice, enc("acceptRequest", [L5, 1n, alice.h160, [], []]), "buy an expired listing");
await exec(bob, REG, encN("approve", ["0x0000000000000000000000000000000000000000", xb]), "Bob withdraws the approval (clean up)");
t5a && !v4 && t5b && t5c ? ok("T5 cancelled, withdrawn and expired listings cannot be bought") : bad("T5");

// T6 events for an inbox: RequestCreated logs via eth_getLogs
console.log("\nT6 inbox: read RequestCreated events");
const ev = MA.find((x: any) => x.type === "event" && x.name === "RequestCreated");
const latest = await pc.getBlockNumber();
const logs = await pc.getLogs({ address: M, event: ev, fromBlock: latest - 400n, toBlock: latest });
console.log("  events found:", logs.length, logs.map((l: any) => `#${l.args.requestId} ${l.args.isListing ? "listing" : "offer"} by ${who(l.args.creator)} ${fmtU(l.args.pricePerToken)} USDC`).join("; "));
logs.length >= 6 ? ok("T6 RequestCreated events readable (no own server needed)") : bad("T6 only " + logs.length + " events");

console.log("\n" + results.join("\n"));
fs.writeFileSync("/tmp/dd-signer/market-results.txt", results.join("\n") + "\n");
process.exit(0);
