// node demo/test.js : the page's own hashing against the contract, and every attempt against X Layer.
const c = require("./checked.js"), assert = require("assert");
(async () => {
  assert.equal(c.hex(c.keccak256(new Uint8Array())), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  const a = await c.approval();
  for (const id of [1, 2]) {
    const sel = c.hex(c.keccak256(new TextEncoder().encode("approvalDigest(uint256,bytes32)"))).slice(0, 10);
    assert.equal(c.hex(c.digest(await c.payment(id), a.verdict)), await c.call(c.CONTRACT, sel + c.word(id) + a.verdict.slice(2)));
  }
  const want = { real: true, to: false, amount: false, other: false, sig: false };
  for (const k in want) { assert.equal(await c.attempt(k, "0x000000000000000000000000000000000000dEaD"), want[k], k); console.log(k, want[k] ? "accepted" : "refused"); }
  assert.equal(await c.attempt("order", c.ORDER_PAID), true); console.log("order, unchanged accepted");
  assert.equal(await c.attempt("order", c.ORDER_PAID.replace("frozen", "latest")), false); console.log("order, one word changed refused");
})().catch(e => { console.error("FAIL", e.message); process.exit(1); });
