# Independent checks for Checked Payments

[Report](17cb1b7/REPORT.md) · [X Layer results](17cb1b7/trace-01/stdout.txt) · [Local payment histories](17cb1b7/evidence/logs/lifecycle-01.json) · [Wallet test vector](17cb1b7/evidence/logs/abi-example.json)

Pavlo Tvardovskyi (@pipavlo82) reproduced the author's checks against [17cb1b7](https://github.com/babyblueviper1/checked-payments/commit/17cb1b76ffc0c3954f472ace170091e99c15515d) on 30 December 2026. The expected outcomes were known before the run.

**What happens if a payment succeeds but the caller loses the response?** In a local EVM, the first transaction paid the recipient. A second transaction with the same payment ID and release calldata returned `NotHeld()`. The recipient kept exactly one payment and the history contained one `Paid` event. A wallet can look up the original payment ID to show what happened.

| Question | Evidence |
| --- | --- |
| Did the network precompile work with the simulator? | 15/15 cases matched on X Layer mainnet using `eth_call` with temporary state overrides. Both local simulations produced the same 15 result lines. |
| When does a payment become refundable? | In separate local histories, release succeeded at expiry T, refund returned `TooEarly()` at T, and a still-held payment was refunded at T+1 second. |
| Can the wallet compute the example approval digest? | The attached Python example and Solidity produced the same 32 bytes for the supplied input. |
| What did Foundry cover? | 9/9 local tests passed twice with a mocked signature check. |

The network simulator tries both releases inside a single call that reverts. The additional local check preserves state across two separate transactions. These answer different questions. No contract was deployed and no funds moved on chain. The report covers this revision only, before ERC-8373 key binding.

## Verify the saved records offline

From the repository root, use Python 3.12 with only the standard library.

```sh
python3 -I -B -S verification/17cb1b7/verify_rpc.py
```

The command checks the [manifest](17cb1b7/SHA256SUMS), reconciles local balances and events, and compares the recorded RPC results with both local runs. The RPC responses are unsigned observations. The manifest's SHA-256 is `1355e5d88cfbc0988598a3c64671ecede8f1aae04a18f49b9e92bebd3b1d5779`.

For a fresh run, start in `verification/17cb1b7/` and follow the [reproduction instructions](17cb1b7/REPORT.md#reproduction). Only the separate external capture step sends the compiled runtimes and synthetic data to the RPC provider. Keep the original records intact and put any new observations in a separate directory.

## Note from January 1, 2027

The records are published unchanged, so their checksums still hold. Two phrases in the [report](17cb1b7/REPORT.md) need their date: "Private team record" was its status on December 30, 2026, before this repository was public, and "Keep it private" is about the `fresh.*` folder a rerun creates on your own machine.
