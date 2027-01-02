// Offline Chrome test for step 4. In a disposable checkout with Chrome installed:
// npm install --no-save --package-lock=false playwright-core
// node page/test-review-browser.js
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { chromium } = require("playwright-core");
const { word } = require("../demo/checked.js");
const { SEL, RPCS } = require("./wallet.js");

const fixture = path.join(__dirname, "../examples/page/review_payment5.json");
const text = fs.readFileSync(fixture, "utf8").replace(/\r\n?/g, "\n");
const { record, public_key, approval_signature, approval_digest } = JSON.parse(text);
const approval = public_key + approval_signature.slice(2) + approval_digest.slice(2);
const emptyPayment = "0x" + word(0).repeat(7);
const origin = "https://page.invalid";
const assets = ["/page/index.html", "/page/wallet.js", "/page/steps.js", "/demo/checked.js", "/CLAIMS.md"];

// Vary only the payment state. The precompile response is a stub for the published bytes.
function reply({ to, data }, state) {
  if (to.toLowerCase() === record.contract.toLowerCase()) {
    // The demo also looks up two unrelated payments on startup.
    if ([1, 2].some(id => data === SEL.payments + word(id))) return emptyPayment;
    assert.equal(data, SEL.payments + word(5));
    return "0x" + [record.payer, record.expires, state, record.recipient,
      record.amount_wei, record.purpose, record.reviewer_key].map(word).join("");
  }
  assert.equal(to.toLowerCase(), "0x786c617965720000000000000000000000000100");
  assert(data.toLowerCase() === approval.toLowerCase(), "Unexpected precompile input for payment 5");
  return "0x" + word(1);
}

async function check(browser, method, label, state, size) {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block", isMobile: true,
    hasTouch: true, viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let reviewCalls = 0;
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === origin && assets.includes(url.pathname))
      return route.fulfill({ path: path.join(__dirname, "..", url.pathname) });
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 200, headers });
    try {
      assert(RPCS.includes(url.origin));
      assert.equal(req.method(), "POST");
      const q = req.postDataJSON();
      assert.equal(q.method, "eth_call");
      const result = reply(q.params[0], state);
      if (result !== emptyPayment) reviewCalls++;
      return route.fulfill({ headers, json: { jsonrpc: "2.0", id: q.id, result } });
    } catch (e) { errors.push(e.message); return route.abort(); }
  });

  try {
    await page.goto(origin + "/page/index.html#step-4");
    const box = page.locator("#revout"), deliver = page.locator("#deliver");
    const input = size ? text + " ".repeat(size - Buffer.byteLength(text)) : text;
    if (method === "paste") {
      await box.fill(input);
      await page.locator("#revbtn").click();
    } else {
      await page.locator("#revfile").setInputFiles(size
        ? { name: "answer.json", mimeType: "application/json", buffer: Buffer.from(input) } : fixture);
    }
    if (size > 1000000) {
      await page.locator("#revres").getByText(/over 1 MB/).waitFor();
      assert.equal(await box.inputValue(), "");
      assert.equal(await deliver.isVisible(), false);
      assert.equal(reviewCalls, 0);
    } else {
      await page.locator("#revlines dd").nth(4).waitFor({ state: "attached" });
      assert.equal(await box.inputValue(), input);
      const held = label === "Held";
      assert.deepEqual(await page.locator("#revlines dd").allTextContents(),
        ["yes", held ? "yes" : "no", "yes", "yes", "yes"]);
      assert.equal(await deliver.isVisible(), held);
      assert.equal(reviewCalls, 2 * RPCS.length);
      for (const width of [375, 320, 640, 641, 1280]) {
        await page.setViewportSize({ width, height: 812 });
        const layout = await page.locator("#revlines").evaluate(list => ({
          page: document.documentElement.scrollWidth, extra: list.scrollWidth - list.clientWidth,
          readable: [...list.querySelectorAll("dd")].every(field => field.clientWidth > 0)
        }));
        assert(layout.page <= width && layout.extra <= 1 && layout.readable,
          method + " " + label + " at " + width + "px overflowed " + JSON.stringify(layout));
      }
    }
    assert.deepEqual(errors, []);
    console.log("ok", method, label, size ? size + " bytes" : "5 widths");
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const [label, state] of Object.entries({ Held: 1, Paid: 2, Refunded: 3 }))
      for (const method of ["paste", "file"]) await check(browser, method, label, state);
    for (const size of [999999, 1000000, 1000001]) await check(browser, "file", "Paid", 2, size);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
