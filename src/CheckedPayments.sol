// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// Holds a payment until an independent reviewer, chosen by the payer, has approved exactly that payment
/// with an ML-DSA-65 (FIPS 204, empty context) signature, checked by X Layer's precompile.
/// Prototype, not audited.
contract CheckedPayments {
    address public constant ML_DSA_65 = 0x786C617965720000000000000000000000000100;
    uint256 public constant PK_LEN = 1952;
    uint256 public constant SIG_LEN = 3309;
    bytes32 public constant DOMAIN = keccak256("CheckedPayments.v1.approve");

    enum State { None, Held, Paid, Refunded }

    struct Payment {
        address payer;
        uint64 expires;      // approvals are accepted up to and including this time; refund after it
        State state;
        address payable to;
        uint256 amount;
        bytes32 purpose;     // sha256 of the text the reviewer reads: what is bought, and the criteria
        bytes32 reviewerKey; // sha256 of the reviewer's ML-DSA-65 public key
    }

    uint256 public count;
    mapping(uint256 => Payment) public payments;

    event Held(uint256 indexed id, address indexed payer, address indexed to, uint256 amount, bytes32 purpose, bytes32 reviewerKey, uint64 expires);
    event Paid(uint256 indexed id, bytes32 indexed verdict);
    event Refunded(uint256 indexed id);

    error BadInput();
    error NotHeld();
    error NotPayer();
    error TooEarly();
    error TooLate();
    error WrongReviewer();
    error BadSignature();
    error TransferFailed();

    function hold(address payable to, bytes32 purpose, bytes32 reviewerKey, uint64 expires) external payable returns (uint256 id) {
        if (msg.value == 0 || to == address(0) || reviewerKey == 0 || expires <= block.timestamp) revert BadInput();
        id = ++count;
        payments[id] = Payment(msg.sender, expires, State.Held, to, msg.value, purpose, reviewerKey);
        emit Held(id, msg.sender, to, msg.value, purpose, reviewerKey, expires);
    }

    /// What the reviewer signs. It fixes the chain, this contract, every field of the payment and the
    /// digest of the full verdict record, so an approval cannot be moved to another payment.
    function approvalDigest(uint256 id, bytes32 verdict) public view returns (bytes32) {
        Payment storage p = payments[id];
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), id, p.payer, p.to, p.amount, p.purpose, p.reviewerKey, p.expires, verdict));
    }

    /// Anyone may deliver the approval; it can only pay the recipient named when the payment was held.
    function release(uint256 id, bytes32 verdict, bytes calldata pk, bytes calldata sig) external {
        Payment storage p = payments[id];
        if (p.state != State.Held) revert NotHeld();
        if (block.timestamp > p.expires) revert TooLate();
        if (pk.length != PK_LEN || sha256(pk) != p.reviewerKey) revert WrongReviewer();
        if (sig.length != SIG_LEN || !_verify(pk, sig, approvalDigest(id, verdict))) revert BadSignature();
        p.state = State.Paid;
        emit Paid(id, verdict);
        (bool ok,) = p.to.call{value: p.amount}("");
        if (!ok) revert TransferFailed();
    }

    /// No approval in time: the payer takes the money back.
    function refund(uint256 id) external {
        Payment storage p = payments[id];
        if (p.state != State.Held) revert NotHeld();
        if (msg.sender != p.payer) revert NotPayer();
        if (block.timestamp <= p.expires) revert TooEarly();
        p.state = State.Refunded;
        emit Refunded(id);
        (bool ok,) = p.payer.call{value: p.amount}("");
        if (!ok) revert TransferFailed();
    }

    /// On a chain without the precompile the call succeeds with no data: that must read as "not valid".
    function _verify(bytes calldata pk, bytes calldata sig, bytes32 digest) private view returns (bool) {
        (bool ok, bytes memory out) = ML_DSA_65.staticcall(abi.encodePacked(pk, sig, digest));
        return ok && out.length == 32 && abi.decode(out, (uint256)) == 1;
    }
}
