# Checked Payments · reviewer reproduction

30 December 2026 · Pavlo Tvardovskyi · [4ff2adabd1f71d01dee735092cdbebf8ceb36e6c](https://github.com/babyblueviper1/checked-payments/commit/4ff2adabd1f71d01dee735092cdbebf8ceb36e6c)

**21 of 21 checks passed.** I ran the author's reviewer suite with its expected outcomes already known. The payment ran locally. Two read-only calls went to the ML-DSA-65 precompile on X Layer. No deployment or funds were involved.

| Evidence | What I observed |
| --- | --- |
| [Reviewer run](reviewer-run.json), first 19 checks | Anvil, chain ID 196, mocked signature precompile. The payment matched its order, release paid the local recipient, and the expected refusals were recorded. |
| [Same run](reviewer-run.json), last two checks | X Layer, chain ID 196. The approval returned 1. A refusal supplied as an approval returned 0. |
| [Earlier local pass](local/reviewer-01.json) and [repeat](local/reviewer-02.json) | The same first 19 lines. For these two earlier runs only, local library calls stood in for the RPC checks. |
| [Contract tests](local/foundry.txt) | 9/9 locally with the signature check mocked. These are separate from the 21 above. |

The two RPC calls used `latest` between observations of blocks 79,890,416 and 79,890,419. Neither call was pinned to a particular block. The capture stores response words, local clock times and hashes. The hashes alone cannot authenticate a provider response. No raw public key, signature or private signing material is needed to read the report. Repeating the suite generates fresh test keys and different hashes.

## What the wallet should say

- **Payment matches order.** The reviewer compares the held payment with the exact order bytes. It does not establish delivery or whether the work met the criteria.
- **Time to request approval.** At 120 seconds remaining all nine conditions passed. At 119 only `time_left_to_deliver` failed.
- **Time to submit an existing approval.** The contract accepts release through the expiry timestamp. Refund eligibility begins after it. See the [separate lifecycle traces in PR #1](https://github.com/babyblueviper1/checked-payments/pull/1).
- **After a timeout.** Show an unknown result until the original transaction is accounted for. A failed repeat alone does not establish how much the recipient received.

The [ABI example](local/abi-example.json) is a byte-for-byte copy from [the earlier record](https://github.com/babyblueviper1/checked-payments/blob/c01f18872318429b8bbdeaa36448d7aee432c827/verification/17cb1b7/evidence/logs/abi-example.json). The reviewer reproduced its 32-byte digest. The compiled contract matches the earlier runtime SHA-256 `5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0`. The two commits have separate evidence. This version uses native OKB and a reviewer key hash. ERC-8373 address binding and a deployed payment are outside this run.

Try the [two-state retry demo](demo/README.md) offline. The one-file page replays saved results from two earlier, local PR #1 traces on the identical contract runtime.

## Repeat the checks

From the repository root, check the saved records offline with Python 3.12. The upstream suite exits with `sys.exit(bad > 0)`, so the successful exit is recorded as JSON `false`.

```sh
python3 -I -B verification/4ff2ada/check.py
```

To recompute the fixture digest and two time decisions use the pinned reviewer sources. In an isolated Python environment with `cryptography==50.0.0`, `eth-abi==5.2.0`, `eth-utils==6.0.0` and `pycryptodome==3.24.1`, run the following command. No RPC is needed.

```sh
python3 -I -B verification/4ff2ada/check.py --rules
```

For a fresh network reproduction only, use Linux with Foundry 1.7.1, Anvil in `~/.foundry/bin`, a free loopback port 8597 and the source files at [the pinned revision](https://github.com/babyblueviper1/checked-payments/tree/4ff2adabd1f71d01dee735092cdbebf8ceb36e6c). Use a new output path outside this archive.

```sh
forge build --use 0.8.34
python3 -I -B verification/4ff2ada/capture.py . ../fresh-reviewer.json --xlayer
```

The wrapper checks the pinned source and runtime hashes, runs the upstream script unchanged and records its stdout. Anvil handles the local state. The external requests are chain metadata and two `eth_call` reads of `0x786c617965720000000000000000000000000100` at `https://rpc.xlayer.tech`. Each precompile input is 5,293 bytes of test public key, signature and digest. Compare the decisions across fresh runs.
