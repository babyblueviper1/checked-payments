# Did the retry pay twice?

Open [index.html](index.html) in a browser from disk. No account, server, wallet extension or network is required. The page replays two saved views of one synthetic payment. It never submits a request.

## Demo script · about 25 seconds

| Time | Show | Speaker |
| --- | --- | --- |
| 0–8 s | Receipt missing | **Pavlo** — The wallet sends a payment and loses the response. A retry fails. Did the first payment go through? We still don't know. |
| 8–15 s | Choose **Restore missing receipt** | **Pavlo** — Now the original receipt shows one Paid event. The recipient received 0.001 OKB. The retry added zero. |
| 15–21 s | Expand **Inspect the two local runs** | **Pavlo** — We replayed this twice with separate transaction IDs. Both local runs agree. |
| 21–25 s | Return to the result | **Suggested handoff to Federico** — Now let's look at what the reviewer actually approved. |

The two payment traces come from the [PR #1 archive](https://github.com/babyblueviper1/checked-payments/tree/c01f18872318429b8bbdeaa36448d7aee432c827/verification/17cb1b7). The **simulated timeout** hides an existing response from the first view. The first transaction ID stays visible. The timeline shows the first run. The second run independently starts from fresh synthetic state and must give the same two decisions. The presentation is separate from the [reviewer reproduction](../README.md). No mainnet payment is shown.

## Recompute both views

Use Node 22 and an authenticated GitHub CLI with read access to the private repository. From this directory in Bash, save the three inputs outside the checkout. If the hosted engine changes, use the archived matching version or stop at the failed pin. The script checks each SHA-256 before consuming that file.

```sh
set -eu
tmp=$(mktemp -d)
root='repos/babyblueviper1/checked-payments/contents/verification/17cb1b7/evidence/logs'
pin=c01f18872318429b8bbdeaa36448d7aee432c827
for run in 01 02; do
  gh api -H 'Accept: application/vnd.github.raw+json' \
    "$root/lifecycle-$run.json?ref=$pin" > "$tmp/lifecycle-$run.json"
done
curl -fsSL https://re4ctor.com/retry-check/reconcile.mjs -o "$tmp/reconcile.mjs"
node replay.mjs "$tmp/reconcile.mjs" "$tmp/lifecycle-01.json" "$tmp/lifecycle-02.json"
```

The Node step runs offline. It compares both recomputations against [results.json](results.json) and the data embedded in the HTML. Append `--print` to emit the regenerated record instead. The browser displays recorded decisions. It does not load or execute the remote engine.

## Interpretation

- Each `normal_retry` case is a separate, zero-fee py-evm fixture on chain 31337. At 60 and 59 seconds before expiry the same release calldata is used in two transactions with different nonces. State roots connect the steps.
- The adapter checks the pinned fixture, release calldata identity, event list, recorded payment count and balances. The first release generated one `Paid` event. Its recipient gained exactly 1,000,000,000,000,000 base units. The second release returned `NotHeld()` and changed none of the three balances.
- We model one authorization for payment 1 at the fixture contract. Each transaction hash is a receipt ID. The first transaction hash plus `/Paid` labels its single recorded settlement within this example. That label is local to the demo.
- The demo registers OKB with 18 decimals in a separate in-memory instance of ReceiptOS Wallet Reconciliation v1. The pinned website module has no built-in OKB entry. The public site and the original engine file stay unchanged. All arithmetic uses integer base units.
- With partial history the rows are `unknown` and `failed`. The total stays unset. With complete history they are `settled` and `failed`. One distinct settlement times the authorized amount agrees with the recorded recipient balance change. The policy's `confirmed_minor` counts **extra** settlements only.
- Scope is one synthetic order with no other transfers. The policy relies on the supplied rows. It cannot authenticate the provider, guarantee the completeness of live chain history, or determine whether a product was delivered.
