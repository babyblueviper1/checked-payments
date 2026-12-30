// Reconcile one known full-price order in each of two independent local runs.
// No RPC, signing, payment submission or fetching. Input files must match the pins.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [modulePath, firstPath, secondPath, mode] = process.argv.slice(2);
if (!secondPath || (mode && mode !== '--print')) {
  throw Error('Usage: node replay.mjs reconcile.mjs lifecycle-01.json lifecycle-02.json [--print]');
}

function pinned(file, expected) {
  const bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Unexpected input ' + file);
  return bytes;
}

const engine = '08734b15ed68e6a73552e139d423abe30a2610476038cfa3d3e00771085f2081';
const runtime = '5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0';
const logs = [
  [firstPath, '31ea00b3f50b33c377b6e599b983675a01dd3edb29aa14a64295447f3bdef776'],
  [secondPath, '3cee88c299b6a9ee2b1dfaf65c2a46fd798f61f8f98cdd7e3b809099f445a726'],
];
const moduleBytes = pinned(modulePath, engine);
const { reconcile, scales } = await import('data:text/javascript;base64,' + moduleBytes.toString('base64'));
assert.equal(Object.hasOwn(scales, 'OKB'), false);
scales.OKB = 18; // Display convention in this isolated process. All calculations use base units.

const header = 'provider,account,order_id,receipt_id,settlement_id,status,amount_minor,currency,coverage,authorization';
const policy = 'receiptos.wallet-reconciliation.v1';
const account = '31337:0x' + 'dd'.repeat(20); // runner/lifecycle.py at c01f188
const amount = 10n ** 15n;

function classify(rows, coverage) {
  const lines = rows.map(([tx, settlement, status]) =>
    ['CheckedPayments', account, 'payment-1', tx, settlement, status, amount.toString(),
      'OKB', coverage, 'single'].join(','));
  const report = reconcile([header, ...lines].join('\n') + '\n');
  assert.equal(report.policy, policy);
  assert.equal(report.rows, 2);
  assert.equal(report.orders.length, 1);
  const order = report.orders[0];
  assert.equal(order.receipts, 2);
  assert.equal(order.amount_minor, String(amount));
  assert.equal(order.duplicates, 0);
  assert.equal(order.confirmed_minor, '0'); // Gross extras only. This is not the payout.
  const paid = order.unresolved ? null : String(BigInt(order.settled) * BigInt(order.amount_minor));
  return { order, paidMinor: paid };
}

function replay([path, logSHA256]) {
  const log = JSON.parse(pinned(path, logSHA256));
  assert.equal(log.chainId, 31337);
  assert.equal(log.codeSHA256, runtime);
  assert.deepEqual(log.balancesOrder, ['payer', 'contract', 'recipient']);
  assert.ok(Number.isSafeInteger(log.amount) && BigInt(log.amount) === amount);
  const rows = log.cases.normal_retry;
  assert.equal(rows.length, 3);
  const [hold, original, retry] = rows;
  for (const [i, row] of rows.entries()) {
    assert.ok(row.ok && row.id === 1 && row.balances.every(Number.isSafeInteger));
    assert.match(row.localTxHash, /^[a-f0-9]{64}$/);
    if (i) assert.equal(row.stateRootBefore, rows[i - 1].stateRootAfter);
  }
  assert.deepEqual(rows.map(r => r.action), ['hold', 'release', 'release']);
  assert.deepEqual(rows.map(r => r.relativeSeconds), [-120, -60, -59]);
  assert.deepEqual(rows.map(r => r.actual), ['ok', 'ok', 'NotHeld()']);
  assert.deepEqual(rows.map(r => r.events), [['Held'], ['Paid'], []]);
  assert.deepEqual(rows.map(r => r.paidSoFar), [0, 1, 1]);
  assert.equal(original.callSHA256, retry.callSHA256);
  assert.notEqual(original.transactionNonce, retry.transactionNonce);
  assert.notEqual(original.localTxHash, retry.localTxHash);
  const delta = BigInt(original.balances[2]) - BigInt(hold.balances[2]);
  assert.equal(delta, amount);
  assert.equal(BigInt(hold.balances[1]) - BigInt(original.balances[1]), amount);
  assert.deepEqual(original.balances, retry.balances);

  // The first submission ID remains known. Withhold its outcome to mimic a UI timeout.
  // Only the complete view can use the Paid event and recipient balance change.
  const a = original.localTxHash, b = retry.localTxHash;
  const partial = classify([[a, '', 'unknown'], [b, '', 'failed']], 'partial');
  const complete = classify([[a, a + '/Paid', 'settled'], [b, '', 'failed']], 'complete');
  assert.deepEqual([partial.order.outcome, partial.order.pending, partial.paidMinor], ['unknown', 1, null]);
  assert.deepEqual([complete.order.outcome, complete.order.settled, complete.paidMinor], ['one', 1, String(delta)]);
  return {
    source: { logSHA256, transactions: [a, b], recipientDeltaMinor: String(delta), retryDeltaMinor: '0' },
    views: { partial, complete },
  };
}

const [first, second] = logs.map(replay);
assert.deepEqual(first.views, second.views);
assert.notDeepEqual(first.source.transactions, second.source.transactions);
const result = {
  policy, engineSHA256: engine, sourceCommit: 'c01f18872318429b8bbdeaa36448d7aee432c827',
  runtimeSHA256: runtime, decimals: scales.OKB, sources: [first.source, second.source], views: first.views,
};
if (mode === '--print') {
  console.log(JSON.stringify(result, null, 2));
} else {
  const local = name => readFileSync(new URL(name, import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(local('results.json')), result);
  const saved = local('index.html').match(/<script id="saved" type="application\/json">([^<]+)<\/script>/);
  assert.ok(saved, 'Missing offline evidence');
  assert.deepEqual(JSON.parse(saved[1]), result);
  console.log('Both traces agree with results.json and the offline page. Unknown -> one payout, 0 extra.');
}
