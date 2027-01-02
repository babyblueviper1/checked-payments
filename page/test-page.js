// node page/test-page.js : the page itself, offline. Loads demo/checked.js and page/wallet.js as the browser does,
// with a fake wallet, a fake X Layer and fake page elements, then clicks the real buttons.
// Sends nothing anywhere: every request stays inside this file.
"use strict";
const vm = require("vm"), fs = require("fs"), path = require("path"), assert = require("assert");
const w = require("./wallet.js"), c = require("../demo/checked.js");
let failed = 0, finished = false;
process.on("exit", code => { if (!finished && code === 0) { console.log("FAIL the run ended before the last check"); process.exitCode = 3; } });
const ok = (name, v) => { if (v) console.log("ok  ", name); else { failed++; console.log("FAIL", name); } };

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const SELLER = "0x161DbdD73D025E9aEdd4918a67c28e5bf9A87Fb9";
const ORDER = JSON.stringify({ amount_wei: "1000000000000000", buy: "a test", criteria: ["it is done"], pay_to: SELLER });
const HASH = "0x" + "ab".repeat(32);
const txReceipt = { transactionHash: HASH, from: ACCOUNT, to: c.CONTRACT };
const START = 1_767_225_600;
const PURPOSE = "0x" + require("crypto").createHash("sha256").update(ORDER).digest("hex");
function heldLog(id, { payer = ACCOUNT, seller = SELLER, amount = JSON.parse(ORDER).amount_wei,
  purpose = PURPOSE, key = w.REVIEWER_KEY, expires = START + 3600, address = c.CONTRACT } = {}) {
  return { address, topics: [w.HELD, ...[id, payer, seller].map(v => "0x" + c.word(v))],
    data: "0x" + [amount, purpose, key, expires].map(c.word).join("") };
}
const heldReceipt = id => ({ ...txReceipt, status: "0x1", logs: [heldLog(id)] });

// A new page gets a fresh VM. Only the tab's storage survives a reload.
function tabStorage() {
  const items = new Map();
  return {
    getItem: k => items.get(k) ?? null,
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: k => items.delete(k)
  };
}

function page(opts) {
  const o = Object.assign({ chainAtSend: "0xc4", sendHangs: false }, opts);
  const sent = [], queries = [];
  let clock = START * 1000, receipt = o.receipt || null;
  const el = () => ({
    value: "", textContent: "", hidden: false, disabled: false, className: "", children: [], listeners: {},
    addEventListener(t, f) { this.listeners[t] = f; }, replaceChildren(...k) { this.children = k; }, append(...k) { this.children.push(...k); },
    setAttribute() { }, removeAttribute() { }, click() { }
  });
  const els = {};
  const document = { getElementById: id => (els[id] = els[id] || el()), createElement: () => el(), querySelectorAll: () => [] };
  const text = id => (els[id] ? els[id].children.map(k => k.textContent).join(" ") : "");
  const click = id => { const b = els[id]; if (b.disabled) return Promise.resolve("disabled"); return b.listeners.click(); };
  let chain = "0x1";
  const ethereum = {
    async request({ method, params }) {
      if (method === "eth_requestAccounts") return [ACCOUNT];
      if (method === "wallet_switchEthereumChain") { chain = params[0].chainId; return null; }
      if (method === "eth_chainId") return o.chainAtSend === "same" ? chain : o.chainAtSend;
      if (method === "eth_sendTransaction") {
        sent.push(params[0]);
        if (o.sendError) throw o.sendError;
        if (o.sendHangs) { o.onSend?.(); return new Promise(() => {}); }
        return o.sendResult ?? HASH;
      }
      throw new Error("unexpected wallet call " + method);
    }
  };
  async function fetch(url, init) {
    if (!init) return { arrayBuffer: async () => new ArrayBuffer(0) };
    const { method, params } = JSON.parse(init.body);
    if (method === "eth_getTransactionReceipt") {
      queries.push(params[0]);
      if (o.pausePoll) { o.pausePoll(); return new Promise(() => {}); }
    }
    const result = method === "eth_getBlockByNumber" ? { timestamp: "0x" + Math.floor(clock / 1000).toString(16) }
      : method === "eth_call" ? "0x" + "0".repeat(448)
      : method === "eth_getTransactionByHash" ? o.transactions?.[params[0]] || null
      : method === "eth_getTransactionReceipt" ? o.receipts?.[params[0]] || receipt : null;
    return { json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  }
  const listeners = {};
  const warnsOnReload = () => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    listeners.beforeunload?.(event);
    return event.defaultPrevented;
  };
  const ctx = {
    addEventListener(type, f) { listeners[type] = f; },
    removeEventListener(type, f) { if (listeners[type] === f) delete listeners[type]; },
    document, fetch, sessionStorage: o.sessionStorage || tabStorage(), crypto: globalThis.crypto, TextEncoder, URL, Blob, console,
    setTimeout: (f, ms) => { clock += ms || 0; Promise.resolve().then(f); }
  };
  ctx.window = ctx; ctx.ethereum = ethereum;
  vm.createContext(ctx);
  vm.runInContext("Date.now = () => globalThis.__clock();", ctx);
  ctx.__clock = () => clock;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../demo/checked.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "wallet.js"), "utf8"), ctx);
  document.getElementById("neworder").value = ORDER;
  document.getElementById("mins").value = "60";
  document.getElementById("txhash");
  return { els, sent, queries, text, click, warnsOnReload, setReceipt: r => { receipt = r; } };
}

(async () => {
  // 1. The network is part of the transaction.
  {
    const p = page({ chainAtSend: "same", receipt: heldReceipt(7) });
    await p.click("hold");
    ok("hold: one transaction sent", p.sent.length === 1);
    ok("hold: the transaction names X Layer (chainId 0xc4)", p.sent[0] && p.sent[0].chainId === "0xc4");
  }
  // 2. The wallet moved to another network after connecting: nothing is sent.
  {
    const p = page({ chainAtSend: "0x1" });
    await p.click("hold");
    ok("network changed before sending: nothing sent", p.sent.length === 0);
    ok("network changed before sending: the page says so", /network/i.test(p.text("holdres")));
  }
  {
    const p = page({ chainAtSend: "0xC4", receipt: heldReceipt(8) });
    await p.click("hold");
    ok("chain id written in capitals (0xC4) is still X Layer", p.sent.length === 1);
  }
  // 3. Two clicks hold one payment.
  {
    const p = page({ chainAtSend: "same", sendHangs: true });
    const first = p.click("hold");
    ok("hold button is off from the click", p.els.hold.disabled === true);
    p.click("hold");
    for (let i = 0; i < 5000 && !p.sent.length; i++) await new Promise(r => setImmediate(r));   // the first one goes out
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));   // time for a second
    ok("second click while the first waits: still one transaction", p.sent.length === 1);
  }
  {
    const p = page({ chainAtSend: "same", sendHangs: true });
    p.click("hold");
    p.els.hold.listeners.click();
    for (let i = 0; i < 5000 && !p.sent.length; i++) await new Promise(r => setImmediate(r));   // the first one goes out
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));   // time for a second
    ok("a second click forced through the disabled button: still one transaction", p.sent.length === 1);
  }
  {
    const p = page({ chainAtSend: "same", receipt: null });
    await p.click("hold");
    ok("no answer from X Layer: status unknown", /unknown/i.test(p.text("holdres")));
    ok("after unknown: hold button stays off", p.els.hold.disabled === true);
    await p.click("hold");
    ok("after unknown: a click sends nothing more", p.sent.length === 1);
    await p.click("lookbtn");
    ok("Check again with still no answer: hold stays off", p.els.hold.disabled === true);
    p.setReceipt(heldReceipt(9));
    await p.click("lookbtn");
    ok("Check again finds the first payment: its id is shown", p.els.lookid.value === "9");
    ok("and only then the hold button comes back", p.els.hold.disabled === false);
  }
  {
    const p = page({ chainAtSend: "same", receipt: heldReceipt(10) });
    await p.click("hold");
    ok("a held payment gives the button back", p.els.hold.disabled === false && p.sent.length === 1);
    const q = page({ chainAtSend: "0x1" });
    await q.click("hold");
    ok("a refusal before sending gives the button back", q.els.hold.disabled === false);
  }
  // 4. Reload during the first receipt lookup, before the page times out.
  {
    const sessionStorage = tabStorage();
    await new Promise(pausePoll => { page({ sessionStorage, pausePoll }).click("hold"); });
    const p = page({ sessionStorage });
    ok("reload while waiting: original hash shown and hold disabled", p.text("holdres").includes(HASH) && p.els.hold.disabled);
    await p.click("lookbtn");
    ok("reload: Check again queries the original hash", p.queries.length > 0 && p.queries.every(h => h === HASH));
    ok("reload: no receipt yet, hold stays off", p.els.hold.disabled && !p.sent.length);
    p.setReceipt({ ...heldReceipt(41), transactionHash: "0x" + "cd".repeat(32) });
    await p.click("lookbtn");
    ok("reload: a receipt for another hash leaves hold off", p.els.hold.disabled && /still unknown/i.test(p.text("lookres")));
    p.setReceipt({ ...heldReceipt(41), logs: [] });
    await p.click("lookbtn");
    ok("reload: success without the Held event leaves hold off", p.els.hold.disabled && /still unknown/i.test(p.text("lookres")));
    p.setReceipt(heldReceipt(42));
    await p.click("lookbtn");
    ok("reload: the original Held event restores payment 42", p.els.lookid && p.els.lookid.value === "42" && !p.els.hold.disabled && !p.sent.length);
    ok("reload after success: pending state cleared", !page({ sessionStorage }).els.hold.disabled);
  }
  // 5. Reload after timeout. A confirmed revert also resolves the original hold.
  {
    const sessionStorage = tabStorage();
    const first = page({ sessionStorage });
    await first.click("hold");
    const p = page({ sessionStorage });
    ok("reload after timeout: still waiting for the original transaction", p.els.hold.disabled && p.text("holdres").includes(HASH));
    await p.click("hold");
    ok("reload after timeout: another click sends nothing", p.sent.length === 0);
    p.setReceipt({ ...txReceipt, status: "0x0", logs: [] });
    await p.click("lookbtn");
    ok("reload: reverted transaction unblocks hold without sending", p.queries.includes(HASH) && !p.els.hold.disabled && !p.sent.length && /not held|failed/i.test(p.text("holdres")));
    ok("reload after revert: pending state cleared", !page({ sessionStorage }).els.hold.disabled);
  }
  // Browsers can disable storage. Keep the current page guarded and show the hash.
  {
    const blocked = () => { throw new Error("Storage unavailable"); };
    const p = page({ sessionStorage: { getItem: blocked, setItem: blocked, removeItem: blocked } });
    await p.click("hold");
    ok("storage unavailable: show the hash and keep hold off", p.els.hold.disabled &&
      p.text("holdres").includes(HASH) && /copy the transaction hash/i.test(p.text("holdres")));
    p.setReceipt(heldReceipt(43));
    await p.click("lookbtn");
    ok("storage unavailable: Check again still recovers the hold", p.els.lookid.value === "43" && !p.els.hold.disabled && p.sent.length === 1);
  }
  // 6. The wallet has the request but hasn't returned its hash yet.
  {
    const sessionStorage = tabStorage();
    let first;
    await new Promise(onSend => {
      first = page({ sessionStorage, sendHangs: true, onSend });
      first.click("hold");
    });
    ok("wallet pending: hold disabled and reload warning active", first.els.hold.disabled && first.warnsOnReload());
    const p = page({ sessionStorage });
    ok("reload without a hash: hold disabled with wallet guidance",
      p.els.hold.disabled && /wallet/i.test(p.text("holdres") + p.text("lookres")));
    await p.click("hold");
    ok("reload without a hash: no second send", first.sent.length === 1 && !p.sent.length);
  }
  {
    const sessionStorage = tabStorage();
    const p = page({ sessionStorage, sendError: { code: 4001, message: "User rejected" } });
    await p.click("hold");
    ok("wallet rejection: clear the warning and allow a fresh hold, including after reload",
      p.sent.length === 1 && !p.warnsOnReload() && !p.els.hold.disabled && !page({ sessionStorage }).els.hold.disabled);
  }
  {
    const p = page({ sendResult: "no hash" });
    await p.click("hold");
    ok("invalid wallet reply: keep Hold off with wallet guidance and no reload warning",
      p.els.hold.disabled && !p.warnsOnReload() && !p.queries.length && /wallet/i.test(p.text("holdres")));
  }
  // 7. A smart wallet can wrap the hold. The contract event identifies the payment.
  {
    const sessionStorage = tabStorage();
    await page({ sessionStorage }).click("hold");
    const p = page({ sessionStorage });
    p.setReceipt({ ...heldReceipt(42), from: "0x" + "33".repeat(20), to: "0x" + "44".repeat(20) });
    await p.click("lookbtn");
    ok("reload: smart wallet receipt restores payment 42 from the matching Held event",
      p.els.lookid?.value === "42" && !p.els.hold.disabled && !p.sent.length);
  }
  for (const [name, logs] of [
    ["wrong payer", [heldLog(42, { payer: SELLER })]],
    ["wrong amount", [heldLog(42, { amount: 1 })]],
    ["wrong emitter", [heldLog(42, { address: ACCOUNT })]],
    ["removed log", [{ ...heldLog(42), removed: true }]],
    ["event from another hash", [{ ...heldLog(42), transactionHash: PURPOSE }]],
    ["two matching events", [heldLog(42), heldLog(43)]]
  ]) {
    const sessionStorage = tabStorage();
    await page({ sessionStorage }).click("hold");
    const p = page({ sessionStorage });
    p.setReceipt({ ...heldReceipt(42), logs });
    await p.click("lookbtn");
    ok("reload: " + name + " leaves hold locked without selecting an id",
      p.queries.includes(HASH) && p.els.hold.disabled && !p.els.lookid?.value && page({ sessionStorage }).els.hold.disabled);
  }
  // 8. A lost wallet response is not a rejection. Recover only the exact hold.
  {
    const sessionStorage = tabStorage();
    const first = page({ sessionStorage, sendError: new Error("Wallet disconnected") });
    await first.click("hold");
    const p = page({ sessionStorage });
    ok("no hash: the instructions explain how to find it", /paste/i.test(p.els.recoveryHint?.textContent || "") &&
      !/saved hash/i.test(p.els.recoveryHint?.textContent || ""));
    ok("lost response: keep Hold off and show recovery after reload", first.els.hold.disabled &&
      p.els.hold.disabled && !p.els.recovery?.hidden && !first.warnsOnReload());
    p.els.txhash.value = HASH;
    for (const other of [{ seller: ACCOUNT }, { purpose: HASH }, { key: HASH }, { expires: START + 1 }]) {
      p.setReceipt({ ...heldReceipt(6), logs: [heldLog(6, other)] });
      await p.click("lookbtn");
      ok("wallet history: different " + Object.keys(other)[0] + " stays unresolved", p.els.hold.disabled);
    }
    p.setReceipt({ ...txReceipt, status: "0x0", logs: [] });
    await p.click("lookbtn");
    ok("wallet history: a pasted revert cannot clear a missing hash", p.els.hold.disabled);
    p.setReceipt(heldReceipt(51));
    await p.click("lookbtn");
    ok("wallet history: exact Held restores id without another send", p.els.lookid?.value === "51" &&
      !p.els.hold.disabled && p.els.recovery?.hidden && !p.sent.length);
  }

  // 9. Speed-up and cancellation replace a direct transaction at the same sender and nonce.
  const otherHash = "0x" + "cd".repeat(32);
  const original = { hash: HASH, chainId: "0xc4", from: ACCOUNT, nonce: "0x7", to: c.CONTRACT,
    value: "0x" + BigInt(JSON.parse(ORDER).amount_wei).toString(16),
    input: w.holdData(SELLER, PURPOSE, w.REVIEWER_KEY, START + 3600) };
  const speedUp = { ...original, hash: otherHash };
  const cancellation = { ...speedUp, to: ACCOUNT, value: "0x0", input: "0x" };
  const paidIn = { ...heldReceipt(52), transactionHash: otherHash };
  const cancelled = { ...txReceipt, transactionHash: otherHash, to: ACCOUNT, status: "0x1", logs: [] };
  async function replacement(tx, receipt, seen = true) {
    const sessionStorage = tabStorage();
    await page({ sessionStorage, transactions: seen ? { [HASH]: original } : {} }).click("hold");
    // Only the replacement is still visible to the node now.
    const p = page({ sessionStorage, transactions: { [otherHash]: tx }, receipts: { [otherHash]: receipt } });
    p.els.txhash.value = otherHash;
    await p.click("lookbtn");
    return p;
  }
  {
    const p = await replacement(speedUp, paidIn);
    ok("speed-up: recover payment 52 and leave wallet alone", p.els.lookid?.value === "52" && !p.els.hold.disabled && !p.sent.length);
    const q = await replacement(cancellation, cancelled);
    ok("mined cancellation: release Hold and say why", !q.els.hold.disabled && !q.sent.length &&
      /cancel/i.test(q.text("holdres") + q.text("lookres")));
  }
  // A zero-value self-call can produce logs. Do not confirm a cancellation on that evidence.
  for (const [name, log] of [
    ["Held", heldLog(52)],
    ["unrelated", { address: ACCOUNT, topics: [HASH], data: "0x", removed: false }]
  ]) {
    const p = await replacement(cancellation, { ...cancelled, logs: [log] });
    ok("replacement: " + name + " log keeps Hold locked without claiming cancellation",
      p.els.hold.disabled && !p.els.lookid?.value && !p.sent.length &&
      /Still unknown/i.test(p.text("lookres")) && !/cancellation confirmed/i.test(p.text("holdres")));
  }
  for (const [name, tx, receipt, seen] of [
    ["unknown original nonce", cancellation, cancelled, false],
    ["different nonce", { ...cancellation, nonce: "0x8" }, cancelled],
    ["another sender", { ...speedUp, from: SELLER }, { ...paidIn, from: SELLER }],
    ["another chain", { ...speedUp, chainId: "0x1" }, paidIn],
    ["pending cancellation", cancellation, null],
    ["unrelated receipt", cancellation, { ...cancelled, transactionHash: HASH }],
    ["nonzero transfer", { ...cancellation, value: "0x1" }, cancelled],
    ["different call", { ...speedUp, input: "0x" }, paidIn],
    ["different order", speedUp, { ...paidIn, logs: [heldLog(52, { purpose: HASH })] }]
  ]) {
    const p = await replacement(tx, receipt, seen);
    ok("replacement: " + name + " keeps Hold locked", p.els.hold.disabled && !p.els.lookid?.value && !p.sent.length);
  }
  {
    const sessionStorage = tabStorage();
    let reads = 0;
    const transactions = { get [HASH]() { return ++reads === 1 ? null : original; } };
    await page({ sessionStorage, transactions }).click("hold");
    const p = page({ sessionStorage, transactions: { [otherHash]: cancellation }, receipts: { [otherHash]: cancelled } });
    p.els.txhash.value = otherHash;
    await p.click("lookbtn");
    ok("late propagation: remember the original nonce during polling for a later cancellation",
      reads === 2 && !p.els.hold.disabled && /cancel/i.test(p.text("holdres")));
  }
  {
    const r = { ...paidIn, status: "0x0", logs: [] };
    const p = await replacement(speedUp, r);
    ok("a mined revert on the matching speed-up resolves the hold", !p.els.hold.disabled &&
      !p.els.lookid.value && /not held/i.test(p.text("holdres")));
  }
  {
    const sessionStorage = tabStorage();
    sessionStorage.setItem("checked-payments:pending-hold:0xc4:" + c.CONTRACT.toLowerCase(), HASH);
    const p = page({ sessionStorage, receipt: heldReceipt(53) });
    ok("older tab with only the hash: no polling after reload", p.els.hold.disabled && !p.queries.length);
    await p.click("lookbtn");
    ok("older tab with only the hash: recover its direct hold", !p.els.hold.disabled && p.els.lookid.value === "53");
  }
  // 10. The first paragraph says only what the claim list says.
  {
    const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
    ok("page no longer says the reviewer 'has checked the work'", !/has checked the work/.test(html));
    ok("page says: approves that exact payment and signs with a post-quantum key",
      html.includes("It moves when a reviewer named in advance approves that exact payment and signs with a post-quantum key."));
  }
  // 11. The reviewer's answer can be loaded from a file.
  {
    const p = page({}), box = p.els.revfile, load = f => { box.files = f ? [f] : []; return box.listeners.change(); };
    await load({ size: 9, text: async () => '{"x": 1}' });
    ok("file: its exact text lands in the box and is checked", p.els.revout.value === '{"x": 1}' && /stopped/i.test(p.text("revres")));
    ok("file: a wrong answer never shows the deliver button", p.els.deliver.hidden === true);
    p.els.deliver.hidden = false;
    await load({ size: 8, text: async () => "not JSON" });
    ok("file: a file that isn't JSON is refused and hides the deliver button", /isn't the reviewer's output/.test(p.text("revres")) && p.els.deliver.hidden === true);
    let read = false; await load({ size: 2e6, text: async () => { read = true; return "{}"; } });
    ok("file: one over 1 MB is not read", !read && p.els.revout.value === "" && /over 1 MB/.test(p.text("revres")));
    await load({ size: 1, text: async () => { throw new Error("unreadable"); } });
    ok("file: a read error is shown", /Couldn't read the file/.test(p.text("revres")));
    await load({ size: 8, text: async () => { box.files = [{}]; return '{"old": 1}'; } });
    ok("file: a second file picked meanwhile wins", p.els.revout.value === "");
    p.els.revout.value = "kept"; await load(null);
    ok("file: cancelling the picker changes nothing", p.els.revout.value === "kept");
    ok("file: nothing was sent", p.sent.length === 0);
  }
  finished = true;
  console.log(failed ? failed + " failed" : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e && e.stack || e); process.exit(2); });
