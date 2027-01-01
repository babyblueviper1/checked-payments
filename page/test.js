// node page/test.js : the wallet page's encoding against the real mainnet transactions, and its reads and dry runs against X Layer.
// Sends nothing. Every check is an eth_call or a lookup.
const w = require("./wallet.js"), c = require("../demo/checked.js"), assert = require("assert"), fs = require("fs"), path = require("path");
const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "../deployments/xlayer-mainnet.json"), "utf8"));
const ok = (name, v) => { assert.ok(v, name); console.log("ok  ", name); };
const tx = h => w.rpcAt(w.RPCS[0], "eth_getTransactionByHash", [h]);

(async () => {
  // 1. Calldata, byte for byte against what was sent on mainnet.
  const p2 = (await w.paymentBoth(2)).value, p1 = (await w.paymentBoth(1)).value;
  const h2 = await tx(dep.pay_hold.tx), h1 = await tx(dep.refund_hold.tx);
  ok("hold calldata = mainnet hold of payment 2", w.holdData(p2.to, p2.purpose, p2.reviewerKey, p2.expires) === h2.input);
  ok("hold value = payment 2 amount", BigInt(h2.value) === p2.amount);
  ok("hold calldata = mainnet hold of payment 1", w.holdData(p1.to, p1.purpose, p1.reviewerKey, p1.expires) === h1.input);
  ok("refund calldata = mainnet refund of payment 1", w.refundData(1) === (await tx(dep.refund.tx)).input);
  const r = dep.review, rel = await tx(dep.pay_release.tx);
  ok("release calldata = mainnet release of payment 2", w.releaseData(2, r.verdict, c.bytes(r.public_key), c.bytes(r.approval_signature)) === rel.input);

  // 2. The order file and the reviewer key.
  const order = fs.readFileSync(path.join(__dirname, "../deployments/order_paid.json"));
  ok("sha256 of order_paid.json = payment 2 purpose", (await w.sha256(new Uint8Array(order))) === p2.purpose);
  ok("readOrder accepts order_paid.json", !w.readOrder(order.toString()).error);
  ok("sha256 of the reviewer's public key = REVIEWER_KEY = payment 2 key", (await w.sha256(c.bytes(r.public_key))) === w.REVIEWER_KEY && p2.reviewerKey === w.REVIEWER_KEY);
  ok("readOrder refuses a key named twice", /twice/.test(w.readOrder('{"pay_to":"0x161DbdD73D025E9aEdd4918a67c28e5bf9A87Fb9","amount_wei":"1","buy":"x","criteria":["y"],"buy":"z"}').error || ""));
  ok("readOrder refuses an amount written as a number", /amount_wei/.test(w.readOrder('{"pay_to":"0x161DbdD73D025E9aEdd4918a67c28e5bf9A87Fb9","amount_wei":1,"buy":"x","criteria":["y"]}').error || ""));
  ok("readOrder refuses empty criteria", /criteria/.test(w.readOrder('{"pay_to":"0x161DbdD73D025E9aEdd4918a67c28e5bf9A87Fb9","amount_wei":"1","buy":"x","criteria":[]}').error || ""));

  // 3. The record digest, against the CLAIMS.md worked example and the real review.
  const claims = fs.readFileSync(path.join(__dirname, "../CLAIMS.md"), "utf8"), ex = claims.split("```\n")[1].replace(/\n$/, "");
  ok("canon(worked example) = its canonical bytes", w.canon(JSON.parse(ex)) === ex);
  ok("sha256(canon(real record)) = real verdict", (await w.sha256(new TextEncoder().encode(w.canon(r.record)))) === r.verdict);

  // 4. Checking the real approval: everything passes except "still held" (payment 2 is paid).
  const good = await w.checkReview(r);
  for (const [k, v] of good.lines) ok((k === "The payment is still held" ? "expected no: " : "") + k, k === "The payment is still held" ? v === false : v === true);
  ok("a paid payment is not offered for delivery", good.releasable === false);
  const bad = JSON.parse(JSON.stringify(r)); bad.record.amount_wei = "20000000000000000";
  const b = await w.checkReview(bad);
  ok("control: record with 10x amount fails the digest line", b.lines[0][1] === false);
  ok("control: and fails the names-this-payment line", b.lines.find(l => /names this payment/.test(l[0]))[1] === false);
  const bs = JSON.parse(JSON.stringify(r)); bs.approval_signature = bs.approval_signature.slice(0, 200) + (bs.approval_signature[200] === "0" ? "1" : "0") + bs.approval_signature.slice(201);
  ok("control: one changed signature byte fails X Layer's check", (await w.checkReview(bs)).lines.find(l => /signature check/.test(l[0]))[1] === false);

  // 5. Dry runs: what the contract would say, with nothing sent.
  const now = BigInt((await w.rpcAt(w.RPCS[0], "eth_getBlockByNumber", ["latest", false])).timestamp);
  const payer = p2.payer;
  ok("dry run: a valid hold would pass", (await w.dryRun(payer, w.holdData(p2.to, p2.purpose, w.REVIEWER_KEY, now + 3600n), 1n)) === null);
  ok("dry run: expiry in the past -> BadInput", ((await w.dryRun(payer, w.holdData(p2.to, p2.purpose, w.REVIEWER_KEY, now - 1n), 1n)) || {}).name === "BadInput");
  ok("dry run: refund of a paid payment -> NotHeld", ((await w.dryRun(payer, w.refundData(2))) || {}).name === "NotHeld");
  ok("dry run: delivering the real approval again -> NotHeld", ((await w.dryRun(payer, w.releaseData(2, r.verdict, c.bytes(r.public_key), c.bytes(r.approval_signature)))) || {}).name === "NotHeld");

  // 6. Both endpoints.
  const both = await w.paymentBoth(2);
  ok("both endpoints answered and agree on payment 2", both.answered === 2 && both.agree);
  console.log("all passed");
})().catch(e => { console.error("FAIL", e.message); process.exit(1); });
