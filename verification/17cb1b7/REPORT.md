# Checked Payments • X Layer verification

**Private team record · 30 December 2026 · [17cb1b7](https://github.com/babyblueviper1/checked-payments/tree/17cb1b76ffc0c3954f472ace170091e99c15515d)**

**All 15 published simulator cases passed on X Layer mainnet via `eth_call`.** Each result line matched both local replays exactly. The additional local test submitted the same release in two separate transactions and observed just one payment.

| Evidence | Outcome | What was checked |
| --- | --- | --- |
| [X Layer run](trace-01/stdout.txt) | 15/15 | Real ML-DSA-65 signatures and the network precompile. Temporary code and balance overrides. |
| [Foundry](evidence/logs/foundry.txt) | 9/9 twice | Contract logic with the mocked signature check. [Second run](evidence/logs/foundry-summary.json). |
| Local simulator [1](evidence/logs/local-crypto-01.json) and [2](evidence/logs/local-crypto-02.json) | 15/15 twice | Same upstream tests, fresh keys, local Cancun EVM and `cryptography` verification. |
| Additional lifecycle traces [1](evidence/logs/lifecycle-01.json) and [2](evidence/logs/lifecycle-02.json) | 3/3 twice | Eight local transactions per run across three independent payment histories. |
| [ABI example](evidence/logs/abi-example.json) | 32/32 bytes equal | Python encoding and Solidity `approvalDigest` for one synthetic payment. |

The same cases recur in multiple rows. The totals should be reported separately. The author’s results and README were known before execution. This is an independent reproduction with additional local checks. The scope excludes security auditing, deployment, live transfers and production readiness. ERC-8373 key-to-address binding is absent at this revision. The payment asset is native OKB only.

## What a wallet user sees

| User action | Result | Where observed |
| --- | --- | --- |
| Approve the example payment | The simulated recipient balance increases by exactly 10^15 base units, equivalent to 0.001 OKB. | Mainnet RPC simulation and both local simulations |
| Submit the approval twice within a single call | The call reverts with `NotHeld()`. No payment persists from a reverted call. | Mainnet RPC simulation and both local simulations |
| Retry after an earlier payment succeeded | New transaction, same ID and calldata. The second release returns `NotHeld()`. Recipient balance stays at one payment, and the full history contains one `Paid` event. | Additional stateful local test |
| Release at the expiry timestamp T | The approval succeeds and pays the recipient. | Local only |
| Refund a separate, still-held payment at T and T+1 second | At T the refund returns `TooEarly()`. At T+1 it returns the full amount to the payer. | Local only |

**Demo suggestion.** After a timeout, look up the original payment ID and show its recorded outcome before offering another action. A retry response alone cannot tell the user how the first request ended. The one-payment observation applies to the same ID. Creating another hold would create a different ID.

## X Layer observations

[Run metadata](trace-01/run.json) · [RPC records](trace-01/rpc.ndjson) · [Block readback](block-readback.json) · [Response selectors](selectors.json)

- The [official X Layer network information](https://web3.okx.com/id/onchainos/dev-docs/xlayer/developer/build-on-xlayer/network-information) lists `https://rpc.xlayer.tech` and chain ID 196. The endpoint returned `0xc4`. The capture lasted from 17:45:31.852 to 17:45:39.421 UTC.
- The original simulator used `latest`. The observed opening height was 79,883,695 and the simulator’s closing height was 79,883,702. Both block hashes and timestamps matched a second read by number at 17:46:04 UTC on the same endpoint. These heights bracket the observations. No individual call was pinned to a specific block.
- The simulator made 18 `eth_call` requests, including three digest reads and 15 cases. The positive case returned the full synthetic amount. The 14 expected reverts were `BadSignature()` × 10, `WrongReviewer()` × 1, `NotHeld()` × 1, `TooEarly()` × 1 and `BadInput()` × 1. The 51,648 figure on the positive row measures the driver’s internal release call. It excludes the rest of a transaction.
- The [recorder](capture.py) ran the pinned simulator without modifying its file. It restricts the destination and allowed RPC methods, checks both runtime hashes before transmission and records response metadata. The contract runtime and the driver runtime were supplied only as overrides at the two simulated addresses. The precompile was provided by the network. The RPC operator received the runtime bytes and synthetic test inputs. No transaction was broadcast, no real wallet was used, and no state was published on chain.
- [The verifier](verify_rpc.py) decoded the recorded result and revert selectors, checked them against stdout and compared each of the 15 output lines with both local runs. The per-run headers, signatures and keys are outside that equality claim. The endpoint responses are unsigned observations. The sanitized record contains hashes and selected response fields. It omits request bodies, private source, executable contract code, signatures and keys.

## Local evidence and scope

The supplemental runner used [recorded expectations](runner/expected.json), chain ID 31337, a synthetic clock and zero transaction fees. Each case retains state between transactions. In the retry case, the first release occurred 60 seconds before expiry. The retry followed one second later with identical calldata, a new transaction nonce and the previous state root. The payment state and all three balances stayed unchanged after that retry. The release and refund boundary examples used separate payments.

The [approval function](https://github.com/babyblueviper1/checked-payments/blob/17cb1b76ffc0c3954f472ace170091e99c15515d/src/CheckedPayments.sol#L50-L53) uses the domain, chain ID, contract address, payment ID, payer, recipient, amount, purpose hash, reviewer key hash, expiry and verdict digest. A [Python example](runner/vector.py) encoded these eleven inputs using the standard ABI and Keccak-256. The 352-byte encoding gave the same digest as Solidity.

```text
0x75159b874cb24607d0798a54caf9dc002a18c76f296041c8771779d571e4a882
```

The fixture uses a synthetic reviewer identifier. It checks one encoding example. It establishes neither reviewer identity nor full coverage of all inputs. The local verification adapter uses the [SDK wire format](https://github.com/okx/xlayer-sdk/blob/31161954c8c279276aecb7c260dc286ca70750cb/pqc/rust/ml-dsa/src/precompile.rs) and Python `cryptography` 50.0.0. The successful Foundry build emitted three timestamp and nine type conversion lint warnings.

## Reproduction

The source revision is `17cb1b76ffc0c3954f472ace170091e99c15515d`, tree `84ab5ef7061b63b63ed50e98e4a11cb154439c15`. [Tracked file hashes](evidence/logs/tracked.sha256), [build environment](evidence/logs/environment.txt) and [runtime hashes](evidence/logs/foundry-summary.json) identify the inputs. The original local-only archive was retained unchanged. Its SHA-256 is `094c999b574dc70ddb02236271fc03ac1b38b5a0d057813826adfaad191d6d9b`.

### Verify this bundle offline

From the extracted folder, run the following with Python 3.12. It checks the manifest, the stored local evidence and the X Layer results. It needs no repository or network access. The bundled hashes support file integrity checks, without an external signature or timestamp.

```sh
python3 -I -B -S verify_rpc.py
```

### Run the local checks again

Use Linux or WSL with an authorized local repository containing the pinned commit, Git, Python 3.12, Forge and Cast 1.7.1 in `$HOME/.foundry/bin`, and solc at `$HOME/.local/share/svm/0.8.34/solc-0.8.34`. Package installation can contact the package index. The local runner does not contact X Layer.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r evidence/logs/lifecycle-environment.txt
bash runner/reproduce.sh /absolute/path/to/checked-payments "$PWD/.venv/bin/python"
```

The resulting `fresh.*` directory contains the private checkout and compiled artifacts. Keep it private. Transaction hashes, timings and ephemeral keys vary.

### Repeat the external check only with permission

This separate command transmits the two private runtime bytecodes and synthetic calldata to the X Layer RPC operator. Use a built, clean checkout at the pinned revision and a new empty output directory. The fresh local runner above prints its output directory. Replace the example path with that directory’s `source` subdirectory. The script records its own opening and closing block observations.

```sh
.venv/bin/python -I -B capture.py /absolute/path/to/fresh.run/source "$(mktemp -d)"
```
