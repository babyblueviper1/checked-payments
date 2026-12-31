# What Checked Payments claims

Draft, open for changes until 2026-12-31 20:00 UTC. The commit that freezes it will be named here. After that, a change is a new numbered version, never a silent edit.

This page is enough to work out the expected results without reading the code.

**Setting.** X Layer mainnet, chain id 196. Signatures are ML-DSA-65 (FIPS 204, pure, empty context), checked by the precompile at `0x786c617965720000000000000000000000000100`: input `pk (1952 bytes) || sig (3309 bytes) || message`, answer a 32-byte word, 1 for valid.

**Functions.**

- `hold(address to, bytes32 purpose, bytes32 reviewerKey, uint64 expires) payable returns (uint256 id)`
- `approvalDigest(uint256 id, bytes32 verdict) view returns (bytes32)`
- `release(uint256 id, bytes32 verdict, bytes pk, bytes sig)`
- `refund(uint256 id)`
- `payments(uint256 id) view returns (address payer, uint64 expires, uint8 state, address to, uint256 amount, bytes32 purpose, bytes32 reviewerKey)`, with state 0 none, 1 held, 2 paid, 3 refunded

**The signed message** is the 32 bytes of

`keccak256(abi.encode(DOMAIN, chainId, contract, id, payer, to, amount, purpose, reviewerKey, expires, verdict))`

with `DOMAIN = keccak256("CheckedPayments.v1.approve")`, `purpose` = sha256 of the order file, `reviewerKey` = sha256 of the reviewer's public key, `verdict` = the digest of the reviewer's full record.

## Time

The only clock is `block.timestamp` of the block that carries the transaction, in whole unix seconds. `expires` is in the same unit. Nothing happens by itself: until someone calls `release` or `refund`, the payment stays held.

| Call | Allowed when | One second further |
|---|---|---|
| `hold` | `expires > block.timestamp` | `expires == block.timestamp` fails, `BadInput` |
| `release` | `block.timestamp <= expires` (the boundary is inside) | `expires + 1` fails, `TooLate` |
| `refund` | `block.timestamp > expires` (the boundary is outside) | `expires` itself fails, `TooEarly` |
| the reviewer approves | `expires - t >= 120`, `t` = timestamp of the latest block it read | `119` is refused |

So for a held payment, at every moment, exactly one of `release` and `refund` passes the time check. The other conditions still apply: `release` also needs a valid approval, `refund` also needs the payer.

## The contract

1. A held payment is paid only when `release` gets a valid ML-DSA-65 signature over exactly that payment's signed message, by the key whose sha256 is `reviewerKey`.
2. A signature made for another chain, contract, payment id, payer, recipient, amount, purpose, reviewer key, expiry or verdict does not release it (`BadSignature`).
3. Another public key does not release it (`WrongReviewer`).
4. A payment is paid at most once. A second `release` fails (`NotHeld`), also when the recipient calls back during the payment.
5. Anyone may deliver a valid approval. The money can only go to `to`, and only the full amount.
6. An approval works up to and including `expires`. Later it fails (`TooLate`).
7. Only the payer can refund, only after `expires`, and only the full amount (`NotPayer`, `TooEarly`).
8. A payment is never both paid and refunded.
9. `hold` refuses a zero amount, a zero recipient, a zero reviewer key and an expiry that is not in the future (`BadInput`).
10. If the recipient refuses the money, `release` fails and the payment stays held (`TransferFailed`).
11. No owner, no admin key, no upgrade, no fee.

## The reviewer

12. It signs an approval only if the payment is still held, names this reviewer, carries this order's sha256, matches the order's recipient and amount, the order says what is bought and states criteria, the payer is not the recipient, and at least 120 seconds are left.
    The order is a JSON object with `pay_to` (address), `amount_wei` (a string), `buy` (text) and `criteria` (a list of at least one text). An order that names a key twice is refused.
13. Otherwise it signs a refusal over other bytes. A refusal cannot release a payment. Its record names every check and whether it passed, and its `scope` says that the payment was not approved.
14. It works out the signed message itself and signs nothing if the contract gives a different one.

## Not claimed

- That what was bought was delivered, or meets the criteria.
- That the reviewer is honest or right. The payer chooses the reviewer.
- That the reviewer's key belongs to a known party. An ERC-8373 key binding is planned and is not in this list until it works.
- That the rest of the chain is post-quantum. The payer's own transaction is signed the usual way.
- Tokens. Native OKB only.
- An audit.

## Worked example of the signed bytes

Made-up values, not a real payment. The contract address is one from a local test chain. The contract's own `approvalDigest` returned the same digest there.

- order file, exactly these bytes with no newline at the end:
  `{"amount_wei":"1000000000000000","buy":"one report","criteria":["10 pages","5 sources"],"pay_to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}`
- `purpose` = sha256 of those bytes
- `reviewerKey` = sha256 of the ML-DSA-65 public key made from the 32-byte seed `00 01 02 ... 1f` (its first 32 bytes are `0x48683d91978e31eb3dddb8b0473482d2b88a5f625949fd8f58a561e696bd4c27`). Never use this key.
- `verdict` = sha256 of the text `example verdict`. In real use it is the digest of the reviewer's record.

| # | Field | Value | 32-byte word |
|---|---|---|---|
| 1 | DOMAIN | as in the word | `67fbe071e135b61b4793ee05257ee8501a2832fadd24ab42a140b080d226548a` |
| 2 | chainId | `196` | `00000000000000000000000000000000000000000000000000000000000000c4` |
| 3 | contract | `0x5FbDB2315678afecb367f032d93F642f64180aa3` | `0000000000000000000000005fbdb2315678afecb367f032d93f642f64180aa3` |
| 4 | id | `1` | `0000000000000000000000000000000000000000000000000000000000000001` |
| 5 | payer | `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` | `000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266` |
| 6 | to | `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` | `00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8` |
| 7 | amount | `1000000000000000` | `00000000000000000000000000000000000000000000000000038d7ea4c68000` |
| 8 | purpose | as in the word | `4037c772aaa94653dbcfa298683361912da524188f27edbb5e468e3e3d71b7f9` |
| 9 | reviewerKey | as in the word | `d666806e11cee19a7c989f7445f90dd419cf4d2d51db8c0fdb4c0f0a542238c9` |
| 10 | expires | `1830297600` | `000000000000000000000000000000000000000000000000000000006d182000` |
| 11 | verdict | as in the word | `506c2697be29d78bcc33f1333e84af9628d02dfdd5e17fb7687d7738295e5fa7` |

The bytes that are hashed are the 11 words in this order, 352 bytes, nothing between them.

keccak256 of them, and so the 32-byte message that is signed: `0x72a390da6e1abc72059f725fa7532e040d9510d4546cb5c787a5c111cb19e562`
