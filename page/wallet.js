// The wallet page: make a payment that waits for a check, look one up, deliver an approval, take a refund.
// Builds on demo/checked.js (hashing, digest). No libraries. Payment state is read from two X Layer endpoints.
// Nothing is sent without the wallet asking the user, and every transaction is first tried as a read-only eth_call.
(function () {
"use strict";
const C = typeof module !== "undefined" ? require("../demo/checked.js") : { keccak256, hex, bytes, word, digest, CONTRACT };
const RPCS = ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"];
const CHAIN_HEX = "0xc4";
const HOLD_KEY = "checked-payments:pending-hold:" + CHAIN_HEX + ":" + C.CONTRACT.toLowerCase();
const ML_DSA_65 = "0x786c617965720000000000000000000000000100";
const REVIEWER_KEY = "0x9b91ca994e76eb16a53c755219e1d69219209e5a8cd22b25df671628d395fbcf"; // sha256 of the team reviewer's ML-DSA-65 key
const FROZEN_CLAIMS = "ee2d46dd979399a08e16d6723e9d2260f8258c7329c4a1fcaa22327ddc34ff7b";
const EXPLORER = "https://www.oklink.com/xlayer";
const PK = 1952, SIG = 3309, REVIEW_MARGIN = 120n;
const STATE = ["none", "held", "paid", "refunded"];

const enc = s => new TextEncoder().encode(s);
const sel = sig => C.hex(C.keccak256(enc(sig))).slice(0, 10);
const addrWord = a => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const b32 = h => { const s = h.replace(/^0x/, "").toLowerCase(); if (!/^[0-9a-f]{64}$/.test(s)) throw new Error("not a 32-byte value"); return s; };
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a);
const isBytes32 = hash => typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash);
async function sha256(u8) { return C.hex(new Uint8Array(await crypto.subtle.digest("SHA-256", u8))); }

const SEL = {
  hold: sel("hold(address,bytes32,bytes32,uint64)"), release: sel("release(uint256,bytes32,bytes,bytes)"),
  refund: sel("refund(uint256)"), payments: sel("payments(uint256)"), approvalDigest: sel("approvalDigest(uint256,bytes32)")
};
const HELD = C.hex(C.keccak256(enc("Held(uint256,address,address,uint256,bytes32,bytes32,uint64)")));
const ERRORS = {};
for (const [n, why] of [
  ["BadInput", "The contract refused the payment: zero amount, zero recipient, zero reviewer key or an expiry that isn't in the future."],
  ["NotHeld", "This payment is not held any more: look it up to see whether it was paid or refunded."],
  ["NotPayer", "Only the account that paid can take a refund."],
  ["TooEarly", "The refund opens one second after the expiry, not before."],
  ["TooLate", "The expiry has passed, so no approval can release this payment now."],
  ["WrongReviewer", "This public key is not the reviewer the payer chose."],
  ["BadSignature", "X Layer's signature check says this approval is not for this payment."],
  ["TransferFailed", "The recipient refused the money. The payment stays held."]
]) ERRORS[sel(n + "()")] = { name: n, why };

// Calldata, exactly as the contract's ABI reads it.
function holdData(to, purpose, reviewerKey, expires) { return SEL.hold + addrWord(to) + b32(purpose) + b32(reviewerKey) + C.word(expires); }
function refundData(id) { return SEL.refund + C.word(id); }
function releaseData(id, verdict, pk, sig) {
  const pad = u8 => C.hex(u8).slice(2).padEnd(Math.ceil(u8.length / 32) * 64, "0");
  const pkPart = C.word(pk.length) + pad(pk), offPk = 4 * 32, offSig = offPk + pkPart.length / 2;
  return SEL.release + C.word(id) + b32(verdict) + C.word(offPk) + C.word(offSig) + pkPart + C.word(sig.length) + pad(sig);
}

// Reads. ask() puts the same question to every endpoint and says whether they agree.
async function rpcAt(url, method, params) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) { const e = new Error(j.error.message || "error"); e.data = j.error.data; throw e; }
  return j.result;
}
async function ask(method, params) {
  const got = await Promise.allSettled(RPCS.map(u => rpcAt(u, method, params)));
  const ok = got.filter(g => g.status === "fulfilled").map(g => JSON.stringify(g.value));
  if (!ok.length) throw got[0].reason;
  return { value: JSON.parse(ok[0]), answered: ok.length, agree: ok.length === RPCS.length && ok.every(v => v === ok[0]) };
}
function decodePayment(id, data) {
  const w = data.slice(2).match(/.{64}/g);
  return { id: BigInt(id), payer: "0x" + w[0].slice(24), expires: BigInt("0x" + w[1]), state: Number("0x" + w[2]), to: "0x" + w[3].slice(24), amount: BigInt("0x" + w[4]), purpose: "0x" + w[5], reviewerKey: "0x" + w[6] };
}
async function paymentBoth(id) {
  const r = await ask("eth_call", [{ to: C.CONTRACT, data: SEL.payments + C.word(id) }, "latest"]);
  return { ...r, value: decodePayment(id, r.value) };
}
async function chainNow() { const r = await ask("eth_getBlockByNumber", ["latest", false]); return BigInt(r.value.timestamp); }
async function mldsaValid(pk, sig, msg) {
  const r = await ask("eth_call", [{ to: ML_DSA_65, data: C.hex(pk) + C.hex(sig).slice(2) + C.hex(msg).slice(2) }, "latest"]);
  return { ...r, value: r.value.length === 66 && BigInt(r.value) === 1n };
}
function revertReason(e) {
  const d = typeof e.data === "string" ? e.data : e.data && e.data.data;
  if (d && ERRORS[d.slice(0, 10)]) return ERRORS[d.slice(0, 10)];
  return { name: "Refused", why: e.message || "The call was refused." };
}
// Try a transaction as a read-only call first. Returns null if it would pass, or why it would not.
async function dryRun(from, data, value) {
  const tx = { from, to: C.CONTRACT, data }; if (value) tx.value = "0x" + value.toString(16);
  try { await rpcAt(RPCS[0], "eth_call", [tx, "latest"]); return null; } catch (e) { return revertReason(e); }
}

// The order: a JSON object, no key twice, hashed as the exact bytes typed.
function dupKeys(text) {
  let i = 0; const out = [];
  const ws = () => { while (/\s/.test(text[i])) i++; };
  const str = () => { const s = i; i++; while (text[i] !== '"') { if (text[i] === "\\") i++; i++; if (i > text.length) throw 0; } i++; return JSON.parse(text.slice(s, i)); };
  const val = () => {
    ws();
    if (text[i] === "{") { i++; const seen = new Set(); ws(); if (text[i] === "}") { i++; return; }
      for (;;) { ws(); const k = str(); if (seen.has(k)) out.push(k); seen.add(k); ws(); i++; val(); ws(); if (text[i++] === "}") return; } }
    if (text[i] === "[") { i++; ws(); if (text[i] === "]") { i++; return; } for (;;) { val(); ws(); if (text[i++] === "]") return; } }
    if (text[i] === '"') return str();
    while (i < text.length && !/[,\]}\s]/.test(text[i])) i++;
  };
  val(); return out;
}
function readOrder(text) {
  let o; try { o = JSON.parse(text); } catch (e) { return { error: "The order isn't valid JSON." }; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return { error: "The order must be a JSON object." };
  const twice = dupKeys(text); if (twice.length) return { error: "The order names " + twice[0] + " twice. The reviewer refuses that." };
  if (!isAddr(o.pay_to || "")) return { error: "pay_to must be an address (0x and 40 more characters)." };
  if (typeof o.amount_wei !== "string" || !/^[1-9][0-9]*$/.test(o.amount_wei)) return { error: "amount_wei must be a whole number of wei, written as a string." };
  if (typeof o.buy !== "string" || !o.buy.trim()) return { error: "buy must say what is bought." };
  if (!Array.isArray(o.criteria) || !o.criteria.length || !o.criteria.every(c => typeof c === "string" && c.trim())) return { error: "criteria must be a list with at least one line of text." };
  return { order: o, to: o.pay_to, amount: BigInt(o.amount_wei) };
}
// The record digest, as the reviewer makes it: canonical JSON, names sorted, no spaces, UTF-8.
function canon(v) {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  if (typeof v === "number") throw new Error("a record holds no numbers");
  return JSON.stringify(v);
}
const REFUSE = enc("CheckedPayments.v1.refuse");

// Checks a reviewer's output against the payment on chain, without sending anything.
async function checkReview(out) {
  const r = out.record || {}, id = BigInt(r.payment_id || 0), pk = C.bytes(out.public_key || ""), lines = [];
  const verdict = await sha256(enc(canon(r)));
  lines.push(["The record's digest is the verdict it carries", verdict === (out.verdict || "").toLowerCase()]);
  const pay = await paymentBoth(id), p = pay.value;
  lines.push(["The payment is still held", p.state === 1]);
  lines.push(["The key is the reviewer this payment chose", pk.length === PK && (await sha256(pk)) === p.reviewerKey]);
  lines.push(["The record names this payment's payer, recipient and amount",
    (r.payer || "").toLowerCase() === p.payer && (r.recipient || "").toLowerCase() === p.to && r.amount_wei === p.amount.toString()]);
  let sigOk;
  if (r.decision === "approve") {
    const sig = C.bytes(out.approval_signature || "");
    sigOk = sig.length === SIG && (await mldsaValid(pk, sig, C.digest(p, verdict))).value;
    lines.push(["X Layer's signature check accepts the approval for this payment", sigOk]);
  } else {
    const sig = C.bytes(out.refusal_signature || ""), m = new Uint8Array(57); m.set(REFUSE); m.set(C.bytes(verdict), 25);
    sigOk = sig.length === SIG && (await mldsaValid(pk, sig, m)).value;
    lines.push(["X Layer's signature check accepts the refusal (it can't release anything)", sigOk]);
  }
  return { decision: r.decision, id, verdict, pk, payment: p, agree: pay.agree, lines, releasable: r.decision === "approve" && lines.every(l => l[1]) };
}

// Sending. The transaction names X Layer, so a wallet on another network refuses it, and the wallet's network is
// read again just before, for wallets that ignore the field. Nothing is sent if it isn't X Layer.
async function sendTx(eth, from, data, value, beforeSend) {
  const now = await eth.request({ method: "eth_chainId" });
  let id = null; try { id = BigInt(now); } catch (e) { }
  if (id !== BigInt(CHAIN_HEX)) throw new Error("Your wallet is on another network (" + now + "), not X Layer. Nothing was sent. Switch back to X Layer and try again.");
  const tx = { from, to: C.CONTRACT, data, chainId: CHAIN_HEX }; if (value) tx.value = "0x" + value.toString(16);
  beforeSend?.();
  return eth.request({ method: "eth_sendTransaction", params: [tx] });
}
// One payment at a time. Taken at the click, given back when the result is known. If a transaction was sent and
// X Layer hasn't answered, it stays taken until that transaction's receipt is found.
function holdGuard(pending = null) {
  let state = pending ? "unknown" : "ready";
  return {
    get state() { return state; }, get pending() { return pending; },
    take() { if (state !== "ready") return false; state = "busy"; return true; },
    track(p) { pending = p; },
    done() { state = "ready"; pending = null; },
    unknown() { state = "unknown"; }
  };
}

if (typeof module !== "undefined") { module.exports = { sendTx, holdGuard, SEL, HELD, ERRORS, holdData, refundData, releaseData, readOrder, dupKeys, canon, checkReview, paymentBoth, mldsaValid, dryRun, ask, rpcAt, sha256, RPCS, REVIEWER_KEY }; return; }

// ---------- The page ----------
const $ = id => document.getElementById(id);
const okb = v => { const s = (Number(v) / 1e18).toString(); return s + " OKB"; };
const when = t => new Date(Number(t) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
const short = a => a.slice(0, 8) + "…" + a.slice(-6);
const link = (kind, v) => { const a = document.createElement("a"); a.href = EXPLORER + "/" + kind + "/" + v; a.textContent = short(v); a.target = "_blank"; a.rel = "noopener"; return a; };
function rows(el, list) { el.replaceChildren(...list.flatMap(([k, v]) => { const a = document.createElement("dt"), b = document.createElement("dd"); a.textContent = k; if (v instanceof Node) b.append(v); else b.textContent = v; return [a, b]; })); }
function say(el, head, text, cls) { const b = document.createElement("b"), p = document.createElement("span"); b.textContent = head; b.className = cls || ""; p.textContent = text || ""; el.replaceChildren(b, p); }
const agreeNote = r => r.agree ? "Both X Layer endpoints gave the same answer." : r.answered === 1 ? "Only one X Layer endpoint answered." : "The two X Layer endpoints disagreed. Treat this as unknown.";

let account = null;
async function connect() {
  if (!window.ethereum) throw new Error("No wallet found in this browser. The checks above work without one.");
  [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
  try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] }); }
  catch (e) {
    if (e.code !== 4902) throw e;
    await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{ chainId: CHAIN_HEX, chainName: "X Layer", nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 }, rpcUrls: RPCS, blockExplorerUrls: [EXPLORER] }] });
  }
  $("acct").textContent = account; return account;
}
const send = (data, value) => sendTx(window.ethereum, account, data, value);
const readReceipt = hash => rpcAt(RPCS[0], "eth_getTransactionReceipt", [hash]);
async function receipt(hash, ms, read = readReceipt) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await read(hash); if (r) return r; } catch (e) { }
    await new Promise(r => setTimeout(r, 2000));
  }
  return null;
}
function showPayment(el, p, now, r) {
  const list = [["Status", STATE[p.state] === "held" ? "Held, waiting for the check" : STATE[p.state] === "paid" ? "Paid" : STATE[p.state] === "refunded" ? "Refunded to the buyer" : "No such payment"]];
  if (p.state) list.push(["Amount", okb(p.amount)], ["Buyer", link("address", p.payer)], ["Seller", link("address", p.to)],
    ["Last moment to ask for a review", when(p.expires - REVIEW_MARGIN)], ["Last moment to pay", when(p.expires)], ["Refund possible from", when(p.expires + 1n)],
    ["Order sha256", p.purpose], ["Reviewer key", p.reviewerKey === REVIEWER_KEY ? "the team's reviewer" : p.reviewerKey]);
  list.push(["Chain time", when(now)], ["Endpoints", agreeNote(r)]);
  rows(el, list);
}

// Keep a fingerprint of the requested hold, never the order or any signing material.
// Sender and nonce identify a replacement only for a direct transaction we actually saw.
const fingerprint = text => C.hex(C.keccak256(enc(text.toLowerCase())));
const intent = (payer, amount, data) => fingerprint([payer, BigInt(amount), data].join("/"));
const nonceTag = tx => fingerprint(tx.from + "/" + BigInt(tx.nonce));
const direct = to => isAddr(to) && to.toLowerCase() === C.CONTRACT.toLowerCase();

function storedHold() {
  try {
    const raw = window.sessionStorage.getItem(HOLD_KEY);
    if (isBytes32(raw)) return { hash: raw.toLowerCase() }; // Earlier tabs saved only the hash.
    const p = JSON.parse(raw);
    if (isBytes32(p?.intent) && (!p.hash || isBytes32(p.hash))) return p;
  } catch (e) { /* The tab may have no storage. */ }
  return null;
}
function rememberHold(p) {
  try {
    if (p) window.sessionStorage.setItem(HOLD_KEY, JSON.stringify(p));
    else window.sessionStorage.removeItem(HOLD_KEY);
  } catch (e) { /* Keep guarding this page even if the browser blocks storage. */ }
}
const guard = holdGuard(storedHold());
function syncHold() {
  $("hold").disabled = guard.state !== "ready";
  $("recovery").hidden = guard.state !== "unknown";
  $("lookid").disabled = guard.state !== "ready";
  $("lookbtn").disabled = guard.state === "busy";
  if (guard.pending) {
    $("lookid").value = "";
    $("look").replaceChildren();
    $("refund").hidden = true;
  }
}
function warnReload(event) { event.preventDefault(); event.returnValue = true; }
const copyHint = hash => storedHold()?.hash === hash ? "" : " Copy the transaction hash before reloading this tab.";
function unknownHold(p) {
  guard.unknown();
  syncHold();
  $("recoveryHint").textContent = p.hash
    ? "Use Check again for the saved hash. If you sped up or cancelled, paste the replacement transaction hash from your X Layer wallet first."
    : "Open your wallet activity on X Layer. If you sent this payment, paste its transaction hash below and choose Check again.";
  const detail = p.hash ? "Check the original transaction " + p.hash + "." + copyHint(p.hash)
    : "The wallet did not return a hash to this tab. Check your wallet activity on X Layer.";
  say($("holdres"), "Payment status unknown", detail + " Use Check again in step 3. Do not pay again.", "soft");
  say($("lookres"), "Payment status unknown", detail, "soft");
}

// A wallet may call through another contract. Identify the hold by its emitter and
// all six requested fields, not the outer destination or the first log in a batch.
function heldId(log, hash, p) {
  const t = log?.topics;
  if (!direct(log?.address) || log.removed === true || (log.transactionHash && log.transactionHash.toLowerCase() !== hash) ||
      !Array.isArray(t) || t.length !== 4 || t[0] !== HELD || !t.every(isBytes32) ||
      !/^0x0{24}/i.test(t[2]) || !/^0x0{24}/i.test(t[3]) || !/^0x[0-9a-f]{256}$/i.test(log.data)) return null;
  const [amount, purpose, key, expires] = log.data.slice(2).match(/.{64}/g);
  const call = holdData("0x" + t[3].slice(-40), purpose, key, BigInt("0x" + expires));
  if (p.intent && intent("0x" + t[2].slice(-40), "0x" + amount, call) !== p.intent) return null;
  return BigInt(t[1]) || null;
}
function holdResult(r, hash, p) {
  if (!isBytes32(r?.transactionHash) || r.transactionHash.toLowerCase() !== hash || !isAddr(r.to) ||
      !Array.isArray(r.logs)) return null;
  if (r.status === "0x0") {
    return p.hash === hash && direct(r.to) && !r.logs.length ? { id: null, hash } : null;
  }
  if (r.status !== "0x1" || (!p.intent && !direct(r.to))) return null;
  const ids = r.logs.map(l => heldId(l, hash, p)).filter(id => id !== null);
  return ids.length === 1 ? { id: ids[0], hash } : null;
}

async function transaction(hash) {
  const tx = await rpcAt(RPCS[0], "eth_getTransactionByHash", [hash]);
  if (tx?.hash?.toLowerCase() !== hash || !isAddr(tx.from) || !isAddr(tx.to) ||
      !/^0x[0-9a-f]+$/i.test(tx.nonce) || !/^0x[0-9a-f]+$/i.test(tx.value) ||
      (tx.chainId != null && BigInt(tx.chainId) !== BigInt(CHAIN_HEX))) return null;
  return tx;
}
const matchesCall = (tx, p) => direct(tx.to) && intent(tx.from, tx.value, tx.input) === p.intent;
async function rememberNonce(p, retry = false) {
  if (!p.hash || !p.intent || p.nonceTag || guard.pending !== p) return;
  try {
    const tx = await transaction(p.hash);
    if (guard.pending === p && tx && matchesCall(tx, p)) {
      p.nonceTag = nonceTag(tx);
      rememberHold(p);
    }
  } catch (e) { /* A node may never see the original. Never guess its nonce. */ }
  // The wallet can return before the node knows the transaction. Retry once on this page.
  if (retry && !p.nonceTag) setTimeout(() => rememberNonce(p), 2000);
}
async function recheckHold(p, supplied) {
  if (p.hash) {
    const original = await readReceipt(p.hash);
    if (original) return holdResult(original, p.hash, p);
    await rememberNonce(p);
  }
  if (!isBytes32(supplied) || supplied === p.hash) return null;
  const r = await readReceipt(supplied);
  // No original hash survived the prompt. A revert alone cannot identify this request.
  if (!p.hash) return holdResult(r, supplied, p);
  if (!p.nonceTag || r?.transactionHash?.toLowerCase() !== supplied) return null;
  const tx = await transaction(supplied);
  if (!tx || nonceTag(tx) !== p.nonceTag || r.from?.toLowerCase() !== tx.from.toLowerCase() ||
      r.to?.toLowerCase() !== tx.to.toLowerCase()) return null;
  if (r.status === "0x1" && tx.from.toLowerCase() === tx.to.toLowerCase() &&
      tx.input === "0x" && BigInt(tx.value) === 0n && Array.isArray(r.logs) && !r.logs.length) {
    return { id: null, hash: supplied, cancelled: true };
  }
  if (!matchesCall(tx, p)) return null;
  return holdResult(r, supplied, { ...p, hash: supplied });
}
function finishHold(res, { id, hash, cancelled }, expires) {
  if (id === null) {
    say(res, cancelled ? "Cancelled" : "Not held", (cancelled ? "Wallet cancellation confirmed. " : "The transaction failed. ") + hash, "stop");
  } else {
    say(res, "Held: payment " + id,
      "Send the reviewer the payment id and the original order file. " +
      (expires ? "Ask before " + when(expires - REVIEW_MARGIN) + "." : "Its last moment to ask for a review is shown in step 3."), "go");
    $("lookid").value = id.toString();
  }
  $("txhash").value = "";
  rememberHold(null);
  guard.done();
  syncHold();
  return id;
}

async function hold() {
  const res = $("holdres");
  if (!guard.take()) return;
  syncHold();
  try { await holdOnce(res); }
  finally { if (guard.state === "busy") { if (guard.pending) guard.unknown(); else guard.done(); } syncHold(); }
}
async function holdOnce(res) {
  const order = $("neworder").value, o = readOrder(order);
  if (o.error) return say(res, "Not yet", o.error, "stop");
  try {
    const payer = await connect();
    if (payer.toLowerCase() === o.to.toLowerCase()) return say(res, "Not yet", "The payer can't be the recipient. The reviewer refuses that.", "stop");
    const mins = BigInt(Math.max(5, Math.min(10080, parseInt($("mins").value, 10) || 60)));
    const expires = (await chainNow()) + mins * 60n;
    const purpose = await sha256(enc(order));
    const data = holdData(o.to, purpose, REVIEWER_KEY, expires);
    const no = await dryRun(payer, data, o.amount);
    if (no) return say(res, no.name, no.why, "stop");
    const p = { intent: intent(payer, o.amount, data) };
    say(res, "Confirm in your wallet", "Keep this tab open. You are about to hold " + okb(o.amount) + " for " + o.to + ", until " + when(expires) + ". Order sha256 " + purpose + ".", "soft");
    const hash = await sendTx(window.ethereum, payer, data, o.amount, () => {
      // After the network check but before opening the wallet, even if it never answers.
      guard.track(p);
      rememberHold(p);
      window.addEventListener("beforeunload", warnReload);
    });
    window.removeEventListener("beforeunload", warnReload);
    if (!isBytes32(hash)) return unknownHold(p);
    p.hash = hash.toLowerCase();
    rememberHold(p);
    void rememberNonce(p, true);
    say(res, "Sent, waiting for X Layer…", p.hash + copyHint(p.hash), "soft");
    const r = await receipt(p.hash, 90000, async h => holdResult(await readReceipt(h), h, p));
    if (!r) return unknownHold(p);
    if (finishHold(res, r, expires) !== null) lookup();
  } catch (e) {
    window.removeEventListener("beforeunload", warnReload);
    if (guard.pending) {
      // Only an explicit rejection before a hash came back rules out submission.
      if (e?.code !== 4001 || guard.pending.hash) return unknownHold(guard.pending);
      rememberHold(null);
      guard.done();
    }
    say(res, "Stopped", e?.message || String(e), "stop");
  }
}
async function lookup() {
  if (guard.state === "busy") return;
  if (guard.state === "unknown") {
    const p = guard.pending, supplied = $("txhash").value.trim().toLowerCase();
    say($("lookres"), "Checking X Layer…", p.hash || supplied, "soft");
    let r = null;
    try { r = await recheckHold(p, supplied); } catch (e) { }
    if (guard.state !== "unknown" || guard.pending !== p) return;
    if (!r) {
      const why = supplied && !isBytes32(supplied) ? "Enter a transaction hash starting with 0x followed by 64 hex digits."
        : supplied && p.hash && supplied !== p.hash && !p.nonceTag ? "Could not confirm the original sender and nonce for this replacement."
        : "No confirmed match. Check your wallet activity on X Layer.";
      return say($("lookres"), "Still unknown", why + " Do not send another payment.", "soft");
    }
    if (finishHold($("holdres"), r, null) === null) {
      return say($("lookres"), r.cancelled ? "Cancelled" : "Not held", "You can start a new hold. " + r.hash, "soft");
    }
  }
  const el = $("look"), id = $("lookid").value.trim();
  if (!/^[0-9]+$/.test(id)) return say($("lookres"), "That isn't a payment id", "It is a whole number, shown when a payment is held.", "soft");
  say($("lookres"), "Asking X Layer…", "", "soft");
  try {
    const [r, now] = await Promise.all([paymentBoth(id), chainNow()]);
    if (guard.state !== "ready" || $("lookid").value.trim() !== id) return;
    showPayment(el, r.value, now, r);
    const p = r.value;
    $("refund").hidden = !(p.state === 1 && now > p.expires);
    say($("lookres"), "", "", "");
  } catch (e) { say($("lookres"), "Payment status unknown", "X Layer didn't answer. Press Check again; don't pay again while the status is unknown.", "soft"); }
}
async function refund() {
  const id = $("lookid").value.trim(), res = $("refundres");
  try {
    await connect();
    const no = await dryRun(account, refundData(id));
    if (no) return say(res, no.name, no.why, "stop");
    const hash = await send(refundData(id));
    say(res, "Sent, waiting for X Layer…", hash, "soft");
    const r = await receipt(hash, 90000);
    if (!r) return say(res, "Refund status unknown", "Use Check again before trying anything else.", "soft");
    say(res, r.status === "0x1" ? "Refunded" : "Not refunded", hash, r.status === "0x1" ? "go" : "stop"); lookup();
  } catch (e) { say(res, "Stopped", e.message || String(e), "stop"); }
}
let checked = null;
async function review() {
  const el = $("revlines"), res = $("revres"); checked = null; $("deliver").hidden = true;
  let out; try { out = JSON.parse($("revout").value); } catch (e) { return say(res, "That isn't the reviewer's output", "Paste the JSON the reviewer gave you.", "soft"); }
  say(res, "Checking with X Layer…", "", "soft");
  try {
    const c = await checkReview(out);
    rows(el, c.lines.map(([k, v]) => [k, v ? "yes" : "no"]));
    if (c.decision !== "approve") say(res, "A refusal", "The reviewer refused payment " + c.id + ". A refusal is signed over other bytes, so it can never release the money. After the expiry the buyer can take it back.", "stop");
    else if (!c.releasable) say(res, "Don't deliver this", "At least one check failed. The contract would refuse it.", "stop");
    else { checked = c; $("deliver").hidden = false; say(res, "Ready to deliver", "Anyone may deliver an approval. The money can only go to " + c.payment.to + ". " + (c.agree ? "Both endpoints agree." : ""), "go"); }
  } catch (e) { say(res, "Stopped", e.message || String(e), "stop"); }
}
async function loadReview() {
  const f = $("revfile").files[0]; if (!f) return;
  checked = null; $("deliver").hidden = true; $("revout").value = "";
  if (f.size > 1e6) return say($("revres"), "That isn't the reviewer's output", "The file is over 1 MB. The reviewer's answer is about 12 KB.", "soft");
  let t; try { t = await f.text(); } catch (e) { return say($("revres"), "Couldn't read the file", e.message || String(e), "stop"); }
  if ($("revfile").files[0] !== f) return;                    // another file was picked while this one was being read
  $("revout").value = t; return review();
}
async function deliver() {
  const res = $("revres"), out = JSON.parse($("revout").value);
  try {
    await connect();
    const data = releaseData(checked.id, checked.verdict, checked.pk, C.bytes(out.approval_signature));
    const no = await dryRun(account, data);
    if (no) return say(res, no.name, no.why, "stop");
    const hash = await send(data);
    say(res, "Sent, waiting for X Layer…", hash, "soft");
    const r = await receipt(hash, 90000);
    if (!r) return say(res, "Payment status unknown", "Look the payment up before anything else. A second delivery would only return NotHeld.", "soft");
    say(res, r.status === "0x1" ? "Paid" : "Not paid", hash, r.status === "0x1" ? "go" : "stop");
    $("lookid").value = checked.id.toString(); lookup();
  } catch (e) { say(res, "Stopped", e.message || String(e), "stop"); }
}
async function claims() {
  try {
    const b = new Uint8Array(await (await fetch("../CLAIMS.md")).arrayBuffer()), h = (await sha256(b)).slice(2);
    say($("claimsres"), h === FROZEN_CLAIMS ? "Matches the frozen list" : "Doesn't match the frozen list", "sha256 of the file this page loaded: " + h, h === FROZEN_CLAIMS ? "go" : "stop");
  } catch (e) { say($("claimsres"), "Couldn't load CLAIMS.md", "Its frozen sha256 is " + FROZEN_CLAIMS + ".", "soft"); }
}
async function orderHash() {
  const o = readOrder($("neworder").value), h = await sha256(enc($("neworder").value));
  $("orderhash").textContent = (o.error ? o.error + " " : "") + "sha256 of these exact bytes: " + h;
}
function download() {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([$("neworder").value], { type: "application/json" })); a.download = "order.json"; a.click();
}

$("neworder").value = '{"amount_wei":"1000000000000000","buy":"What you are buying, in one line","criteria":["How the reviewer can tell it is done"],"pay_to":"the seller\'s address, 0x and 40 characters"}';
$("neworder").addEventListener("input", orderHash); orderHash();
if (guard.pending) unknownHold(guard.pending);
else syncHold();
$("hold").addEventListener("click", hold); $("dl").addEventListener("click", download);
$("lookbtn").addEventListener("click", lookup); $("refund").addEventListener("click", refund);
$("revbtn").addEventListener("click", review); $("revfile").addEventListener("change", loadReview); $("deliver").addEventListener("click", deliver);
$("rpcs").textContent = RPCS.join(" and ");
claims();
})();
