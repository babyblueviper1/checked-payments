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
const heldReceipt = id => ({ ...txReceipt, status: "0x1", logs: [{
  address: c.CONTRACT, topics: [w.HELD, ...[id, ACCOUNT, SELLER].map(v => "0x" + c.word(v))]
}] });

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
  let clock = 1_767_225_600_000, receipt = o.receipt || null;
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
      if (method === "eth_sendTransaction") { sent.push(params[0]); if (o.sendHangs) return new Promise(() => { }); return HASH; }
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
      : method === "eth_getTransactionReceipt" ? receipt : null;
    return { json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  }
  const ctx = {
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
  return { els, sent, queries, text, click, setReceipt: r => { receipt = r; } };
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
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
    ok("second click while the first waits: still one transaction", p.sent.length === 1);
  }
  {
    const p = page({ chainAtSend: "same", sendHangs: true });
    p.click("hold");
    p.els.hold.listeners.click();
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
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
  // 6. The first paragraph says only what the claim list says.
  {
    const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
    ok("page no longer says the reviewer 'has checked the work'", !/has checked the work/.test(html));
    ok("page says: approves that exact payment and signs with a post-quantum key",
      html.includes("It moves when a reviewer named in advance approves that exact payment and signs with a post-quantum key."));
  }
  finished = true;
  console.log(failed ? failed + " failed" : "all passed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e && e.stack || e); process.exit(2); });
