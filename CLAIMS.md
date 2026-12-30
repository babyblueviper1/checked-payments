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
13. Otherwise it signs a refusal over other bytes. A refusal cannot release a payment.
14. It works out the signed message itself and signs nothing if the contract gives a different one.

## Not claimed

- That what was bought was delivered, or meets the criteria.
- That the reviewer is honest or right. The payer chooses the reviewer.
- That the reviewer's key belongs to a known party. An ERC-8373 key binding is planned and is not in this list until it works.
- That the rest of the chain is post-quantum. The payer's own transaction is signed the usual way.
- Tokens. Native OKB only.
- An audit.
