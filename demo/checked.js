// Reads Checked Payments on X Layer and asks the chain's ML-DSA-65 check about real and altered approvals.
// No wallet, no server, no libraries. Every answer comes from a read-only eth_call.
"use strict";
const RPC = "https://rpc.xlayer.tech", CHAIN = 196n;
const CONTRACT = "0x51e43c45c1EdC41eD90824b8c0C9104309Dfd138";
const ML_DSA_65 = "0x786c617965720000000000000000000000000100";
const TX_PAID = "0x639432e6ffb527a241c65072aa873b9971df333c5e388ae5dec1a6fcea7de958";
const TX_REFUNDED = "0x7ef84d4e37b2f81fbf777d2ee1817c8d516a363da3dba5039f7e50e3a1d3bc43";
const PK = 1952, SIG = 3309;
// deployments/order_paid.json, byte for byte: its sha256 is the "purpose" the buyer fixed in payment 2.
const ORDER_PAID = "{\n \"pay_to\": \"0x161DbdD73D025E9aEdd4918a67c28e5bf9A87Fb9\",\n \"amount_wei\": \"2000000000000000\",\n \"buy\": \"Trial order, first run on mainnet: the text of the claim list of Checked Payments, one file.\",\n \"criteria\": [\n  \"The file is the frozen version of CLAIMS.md\",\n  \"Its sha256 is the one posted to the team on 2026-12-31\"\n ]\n}\n";

// keccak-256
const MASK = (1n << 64n) - 1n, rol = (x, n) => n ? ((x << n) | (x >> (64n - n))) & MASK : x;
const RC = [], ROT = [], PI = [];
(() => {
  let r = 1, x = 1, y = 0;
  for (let i = 0; i < 24; i++) {
    let c = 0n;
    for (let j = 0; j < 7; j++) { if (r & 1) c |= 1n << BigInt((1 << j) - 1); r = (r << 1) ^ (r & 128 ? 0x171 : 0); }
    RC.push(c);
  }
  ROT[0] = 0n;
  for (let t = 0; t < 24; t++) { ROT[x + 5 * y] = BigInt(((t + 1) * (t + 2) / 2) % 64); [x, y] = [y, (2 * x + 3 * y) % 5]; }
  for (let i = 0; i < 25; i++) PI[i] = (i / 5 | 0) + 5 * ((2 * (i % 5) + 3 * (i / 5 | 0)) % 5);
})();
function keccak256(bytes) {
  const rate = 136, pad = new Uint8Array((Math.floor(bytes.length / rate) + 1) * rate), s = Array(25).fill(0n);
  pad.set(bytes); pad[bytes.length] ^= 1; pad[pad.length - 1] ^= 128;
  for (let o = 0; o < pad.length; o += rate) {
    for (let i = 0; i < rate; i++) s[i >> 3] ^= BigInt(pad[o + i]) << BigInt(8 * (i & 7));
    for (let n = 0; n < 24; n++) {
      const c = [0, 1, 2, 3, 4].map(i => s[i] ^ s[i + 5] ^ s[i + 10] ^ s[i + 15] ^ s[i + 20]);
      for (let i = 0; i < 25; i++) s[i] ^= c[(i + 4) % 5] ^ rol(c[(i + 1) % 5], 1n);
      const b = Array(25);
      for (let i = 0; i < 25; i++) b[PI[i]] = rol(s[i], ROT[i]);
      for (let i = 0; i < 25; i++) { const y = i - i % 5; s[i] = b[i] ^ (~b[y + (i + 1) % 5] & MASK & b[y + (i + 2) % 5]); }
      s[0] ^= RC[n];
    }
  }
  return Uint8Array.from({ length: 32 }, (_, i) => Number((s[i >> 3] >> BigInt(8 * (i & 7))) & 255n));
}

const hex = b => "0x" + Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const bytes = h => Uint8Array.from(h.replace(/^0x/, "").match(/../g) || [], x => parseInt(x, 16));
const word = v => BigInt(v).toString(16).padStart(64, "0");

async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error || j.result == null) throw new Error(j.error ? j.error.message : "no answer");
  return j.result;
}
const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);

async function payment(id) {
  const w = (await call(CONTRACT, "0x" + hex(keccak256(new TextEncoder().encode("payments(uint256)"))).slice(2, 10) + word(id))).slice(2).match(/.{64}/g);
  return { id, payer: "0x" + w[0].slice(24), expires: BigInt("0x" + w[1]), state: Number("0x" + w[2]), to: "0x" + w[3].slice(24), amount: BigInt("0x" + w[4]), purpose: "0x" + w[5], reviewerKey: "0x" + w[6] };
}
// The same bytes the contract hashes in approvalDigest().
function digest(p, verdict) {
  const domain = hex(keccak256(new TextEncoder().encode("CheckedPayments.v1.approve")));
  return keccak256(bytes([domain, CHAIN, CONTRACT, p.id, p.payer, p.to, p.amount, p.purpose, p.reviewerKey, p.expires, verdict].map(word).join("")));
}
// The approval as it was sent to release(): record digest, public key, signature.
async function approval() {
  const d = (await rpc("eth_getTransactionByHash", [TX_PAID])).input.slice(10), at = n => parseInt(d.substr(n * 64, 64), 16) * 2;
  const field = o => d.substr(o + 64, parseInt(d.substr(o, 64), 16) * 2);
  const a = { verdict: "0x" + d.substr(64, 64), pk: bytes(field(at(2))), sig: bytes(field(at(3))) };
  if (a.pk.length !== PK || a.sig.length !== SIG) throw new Error("unexpected approval");
  return a;
}
async function valid(pk, sig, dig) {
  const out = await call(ML_DSA_65, hex(pk) + hex(sig).slice(2) + hex(dig).slice(2));
  return out.length === 66 && BigInt(out) === 1n;
}
// One attempt. Returns whether X Layer accepts the signature for the altered payment.
async function attempt(kind, extra) {
  const [p, a] = await Promise.all([payment(2), approval()]);
  let q = { ...p }, sig = a.sig;
  if (kind === "to") q.to = extra;
  if (kind === "amount") q.amount = p.amount * 10n;
  if (kind === "other") q = await payment(1);
  if (kind === "sig") { sig = a.sig.slice(); sig[100] ^= 1; }
  if (kind === "order") q.purpose = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(extra))));
  return valid(a.pk, sig, digest(q, a.verdict));
}
if (typeof module !== "undefined") module.exports = { keccak256, hex, bytes, payment, digest, approval, attempt, call, word, CONTRACT, ORDER_PAID };

if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const okb = v => (Number(v) / 1e18).toString() + " OKB";
  const when = t => new Date(Number(t) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const rows = (el, list) => el.replaceChildren(...list.flatMap(([k, v]) => { const a = document.createElement("dt"), b = document.createElement("dd"); a.textContent = k; b.textContent = v; return [a, b]; }));
  const say = (el, head, text, cls) => { const b = document.createElement("b"), p = document.createElement("span"); b.textContent = head; b.className = cls; p.textContent = text; el.replaceChildren(b, p); };
  const STATE = ["Unknown", "Waiting for the check", "Paid", "Refunded to the buyer"];
  const show = (p, el) => rows(el, [["Status", STATE[p.state] || "Unknown"], ["Amount", okb(p.amount)], ["Buyer", p.payer], ["Seller", p.to], ["Deadline", when(p.expires)]]);
  const WHY = {
    real: "This is the payment the reviewer approved, so the signature fits.",
    to: "The reviewer signed for one seller. Another address needs another approval.",
    amount: "The amount is part of what was signed.",
    other: "An approval belongs to one payment. It can't be moved to the next one.",
    sig: "One changed byte and it is no longer the reviewer's signature.",
    order: "This is not the text the buyer fixed before paying, so the approval doesn't cover it."
  };
  async function run(kind, extra, el, btn) {
    btn.disabled = true; say(el, "Asking X Layer…", "", "soft");
    try {
      const ok = await attempt(kind, extra);
      say(el, ok ? "Accepted" : "Refused", kind === "order" && ok ? "Same text, letter for letter. The approval covers it." : WHY[kind], ok ? "go" : "stop");
    } catch (e) { say(el, "No answer from X Layer", "The network didn't reply. Try again in a moment.", "soft"); }
    btn.disabled = false;
  }
  document.querySelectorAll("button[data-t]").forEach(b => b.addEventListener("click", () => {
    const to = $("addr").value.trim();
    if (b.dataset.t === "to" && !/^0x[0-9a-fA-F]{40}$/.test(to)) return say($("result"), "That isn't an address", "It should start with 0x and have 40 more characters.", "soft");
    run(b.dataset.t, to, $("result"), b);
  }));
  $("chk").addEventListener("click", () => run("order", $("order").value, $("result2"), $("chk")));
  $("order").value = ORDER_PAID;
  $("c").textContent = CONTRACT; $("tx2").textContent = TX_PAID; $("tx1").textContent = TX_REFUNDED; $("pc").textContent = ML_DSA_65;
  payment(2).then(p => show(p, $("pay"))).catch(() => rows($("pay"), [["Status", "X Layer didn't answer. Reload to try again."]]));
  payment(1).then(p => show(p, $("ref"))).catch(() => rows($("ref"), [["Status", "X Layer didn't answer. Reload to try again."]]));
}
