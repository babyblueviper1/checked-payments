# Checked payments on X Layer

A payment that only moves after an independent reviewer has approved exactly that payment, with a post-quantum signature that X Layer verifies on chain.

Prototype. Not audited, not deployed yet.

## How it works

1. The payer calls `hold` with the money, the recipient, a purpose (sha256 of the text the reviewer reads), the reviewer's key (sha256 of an ML-DSA-65 public key) and an expiry.
2. The reviewer checks the payment and signs `approvalDigest(id, verdict)` with ML-DSA-65 (FIPS 204, empty context). The digest fixes the chain, the contract, the payment id, payer, recipient, amount, purpose, reviewer key, expiry and the digest of the full verdict record.
3. Anyone can deliver the approval with `release`. The contract asks X Layer's precompile at `0x786c617965720000000000000000000000000100` and pays the recipient once.
4. No approval in time: the payer calls `refund` after the expiry. An approval is accepted up to and including the expiry, a refund only after it.

## The reviewer

`reviewer/review.py` reads the held payment from the chain, compares it with the order (the exact file whose sha256 is in `purpose`), and writes a verdict record with every check in it.

- **Approve** only if all nine checks pass: still held, we are the chosen reviewer, the order is the one paid for, same recipient, same amount, it says what is bought, it states criteria, the payer is not the recipient, and there is time left to deliver.
- **Refuse** otherwise. A refusal is signed too, but over other bytes, so it can never release money.
- It computes the digest itself and signs nothing if the contract asks for a different one.

It does not yet check that what was bought was delivered or meets the criteria. The record says so.

## What a wallet should show

- **Two deadlines.** The reviewer signs only while at least 120 seconds are left before the expiry. An approval that is already signed stays valid up to and including the expiry. Show "last moment to ask for a review" and "last moment to pay" separately.
- **After a timeout, look up the payment id before offering anything else.** A repeated `release` returns `NotHeld()`, which only says the payment is no longer held. `payments(id)` says whether it was paid or refunded.

- **If that lookup times out too, say "Payment status unknown" and offer "Check again".** Don't offer to pay again while the status is unknown: a new `hold` is a new payment.

These points come from the independent verification in [`verification/`](verification/).

## What it does not do

- It does not judge the payment. That is the reviewer's work, and the payer chooses the reviewer.
- It does not check that the reviewer's key belongs to a known party. That is what an ERC-8373 key binding is for; not wired in yet.
- The payer cannot cancel before the expiry.
- Native OKB only; no tokens yet.

## Run the checks

```
forge test                  # 9 tests: refunds, expiry, reentry, a chain without the precompile (signature check mocked)
forge build
pip install cryptography    # needs ML-DSA-65; run with 50.0.0
python3 test/simulate.py    # 15 checks with real signatures against X Layer mainnet, by eth_call: nothing is sent
```

```
pip install eth-abi eth-utils "eth-hash[pycryptodome]"
python3 test/reviewer_test.py    # 21 checks of the reviewer on a local chain; two of them ask X Layer mainnet
```

`src/Driver.sol` is only used by the simulation and is never deployed.
