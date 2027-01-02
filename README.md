# Checked payments on X Layer

A payment that only moves after an independent reviewer has approved exactly that payment, with a post-quantum signature that X Layer verifies on chain.

Live on X Layer mainnet since 31 December 2026: `0x51e43c45c1EdC41eD90824b8c0C9104309Dfd138`. The source is published there as an [exact match on Sourcify](https://repo.sourcify.dev/196/0x51e43c45c1EdC41eD90824b8c0C9104309Dfd138).

Prototype, not audited: use small amounts. The five payments so far, three paid and two refunded, are trials between wallets of our own team ([transactions](deployments/xlayer-mainnet.json)). The fifth was held and paid out entirely from the page: [held](https://web3.okx.com/explorer/x-layer/evm/tx/0x6efa37809c16093ba04aebef287d96efed0b91caaef1d028c7cef1ef1ef8728e), [paid](https://web3.okx.com/explorer/x-layer/evm/tx/0xe859b5f06fdc64045c7f56683fcdbf1a83eb5affadb9e47a90ba3b31d84f1ccd).

What it should do was written down and frozen in [`CLAIMS.md`](CLAIMS.md) before the contract went live. CryptoGeekPT then derived the [expected results for 130 cases](https://github.com/CryptoGeekPT/independent-runs/tree/cecc77d6a1cd1fd80f72a30a339f5f0c37850203/runs/2027-01-01-checked-payments-claims-v1-expected) from that list alone, before seeing any code.

## How it works

1. The payer calls `hold` with the money, the recipient, a purpose (sha256 of the text the reviewer reads), the reviewer's key (sha256 of an ML-DSA-65 public key) and an expiry.
2. The reviewer checks the payment and signs `approvalDigest(id, verdict)` with ML-DSA-65 (FIPS 204, empty context). The digest fixes the chain, the contract, the payment id, payer, recipient, amount, purpose, reviewer key, expiry and the digest of the full verdict record.
3. Anyone can deliver the approval with `release`. The contract asks X Layer's precompile at `0x786c617965720000000000000000000000000100` and pays the recipient once.
4. No approval in time: the payer calls `refund` after the expiry. An approval is accepted up to and including the expiry, a refund only after it.

## Who does what

| Part | Who | Ready by |
|---|---|---|
| Contract, reviewer, mainnet deployment | Federico | done December 31 |
| Independent verification, coordination, presenting | Pavlo | with each commit |
| Wallet page | Merlini | first version January 3 |
| Demo video | Merlini, with Echo | draft January 4 |
| Registration and submission | Federico | January 5 |

Echo is an AI agent and works with Merlini.

What we claim is in [`CLAIMS.md`](CLAIMS.md).

## The flow the page and the video show

One story: an agent buys something, and the money waits for an independent check.

1. **Order.** What is bought, for how much, to whom, and the criteria. The page shows the order file and its sha256.
2. **Hold.** The payer sends the OKB with `hold`. The page reads the id from the `Held` event and shows both deadlines.
3. **Review.** The reviewer reads the payment from the chain and compares it with the order. The page shows every check with its result.
4. **Pay.** `release` delivers the approval. X Layer checks the ML-DSA-65 signature, the recipient is paid, and the page links the transaction and the record.
5. **The refusal, the part to remember.** Same order, but the held payment names another recipient. The reviewer refuses, the refusal can't release anything, and the payer gets the money back after the expiry.

**For the page:** the functions are `hold`, `release`, `refund` and `payments(id)`; the events are `Held`, `Paid` and `Refunded`. `purpose` is the sha256 of the exact order file, so hash the bytes, not a re-formatted copy. The contract address, the reviewer's public key and both trial payments are in [`deployments/xlayer-mainnet.json`](deployments/xlayer-mainnet.json).

**For the video:** use only real mainnet transactions, and show the refusal as well as the payment.

## The reviewer

`reviewer/review.py` reads the held payment from the chain, compares it with the order (the exact file whose sha256 is in `purpose`), and writes a verdict record with every check in it.

- **Approve** only if all nine checks pass: still held, we are the chosen reviewer, the order is the one paid for, same recipient, same amount, it says what is bought, it states criteria, the payer is not the recipient, and there is time left to deliver.
- **Refuse** otherwise. A refusal is signed too, but over other bytes, so it can never release money.
- It computes the digest itself and signs nothing if the contract asks for a different one.

It does not check that what was bought was delivered or meets the criteria. The record says so.

### When a program can judge the work

If the order names a check program, `reviewer/review_work.py` runs it on the delivered file, in a sandbox without network, and approves only if it passes. The program's sha256 is in the order, so it is fixed before the money is held. Claims and limits: [`CLAIMS-WORK.md`](CLAIMS-WORK.md). Example with good and bad work: [`examples/work`](examples/work).

It has run on mainnet twice, with the same order terms and check program, between our own wallets:

| Delivered file | Check | Result |
|---|---|---|
| [`work_bad.py`](examples/work/work_bad.py), accepts the units in any order | failed | [held](https://web3.okx.com/explorer/x-layer/evm/tx/0x3ccb3ec96d91a78eb66a1a25bb45fe3aca7165dd08778471ce32c5bdd0b43326), refused ([record](examples/work/record_refused.json)), [refunded](https://web3.okx.com/explorer/x-layer/evm/tx/0x35329ee85192826ca36d7d4f22dcf591d286b3a2dafc1ae7c19016d32ba72874) |
| [`work_good.py`](examples/work/work_good.py) | passed | [held](https://web3.okx.com/explorer/x-layer/evm/tx/0x44a042026d504480a21112b15809d239bc2003a0f64c1195353dbe79819852db), approved ([record](examples/work/record_paid.json)), [paid](https://web3.okx.com/explorer/x-layer/evm/tx/0x2c18eb095b86f980e53e62d702eed9d1c38a14bed5ee5f8d628c7fd973b9e95e) |

```
forge build && python3 test/work_test.py    # 19 checks on a local chain, Linux with bubblewrap
```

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
python3 test/reviewer_test.py    # 22 checks of the reviewer on a local chain; two of them ask X Layer mainnet
```

`src/Driver.sol` is only used by the simulation and is never deployed.
