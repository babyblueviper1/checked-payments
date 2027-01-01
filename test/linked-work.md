# One held payment, 16 reviews

A passing work test is only one of the eleven checks in a delivered-work review.
This local regression test uses the same hold throughout a run. It varies the
delivered file, the program bytes, the order bytes and the remaining time.

## Run locally

Use Linux with Python 3, working bubblewrap and prlimit, and Foundry with Anvil
and a suitable Solidity compiler already installed. The run here used Python
3.12.3, cryptography 50.0.0, eth-abi 5.2.0, eth-utils 6.0.0, bubblewrap 0.9.0,
Foundry 1.7.1 and solc 0.8.34. Keep the example files byte-exact, including LF
line endings. From the project root, with those dependencies on your path, run

```sh
forge build --offline --use 0.8.34
python3 -IB test/linked_work.py
```

To save the public key, signed records and observed calls, add
`--evidence /path/to/new-file.json` to the Python command. Use a fresh path per
run. The program starts a private Anvil instance on loopback, checks the chain
ID (31337) and genesis, deploys the contract and makes one local hold. It
generates an ephemeral reviewer key in memory. No wallet or live RPC is needed.

## What changes the decision?

Each position in the case ID selects one of two values, left to right.

| Position | 0 | 1 |
| --- | --- | --- |
| 1. Delivery | work_good.py | work_bad.py |
| 2. Program | check.py | same program plus one LF |
| 3. Order | order_paid.json | same JSON plus one LF |
| 4. Seconds remaining on chain | 120 | 119 |

Start with `0000`. The work passes and the reviewer approves. Compare it with
`0010`. The JSON still parses to the same object and the work still passes.
The payment names the original bytes, so the reviewer refuses. Compare
`0100` with `0000` to see a different reason for refusal. The program differs
from the one named in the order, so it is never invoked. At `0001` only the
reviewer's time margin fails. This margin is separate from the contract's
release deadline. At `1000` only the delivery fails the program.

The test observes calls to the real sandbox function, checks all eleven flags
by name, recomputes each record digest and verifies the ML-DSA-65 signature
locally. For approval it reads the contract's 32-byte approval digest. For a
refusal it verifies the 57-byte refusal message. The payment stays held.

Each run expects one approval, 15 refusals, eight program calls (four pass,
four fail) and eight skipped calls. The two time points use adjacent blocks.
The key and timestamps can differ between runs. This test covers the review
decision only. It does not attempt release, refund or on-chain signature
verification, and says nothing about work outside the named program.
