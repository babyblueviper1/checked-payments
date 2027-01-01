"""Review 16 variants of one local hold. Run forge build first, then python3 -IB test/linked_work.py."""
import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import mldsa
from eth_abi import decode, encode
from eth_utils import keccak, to_checksum_address

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples" / "work"
sys.path.insert(0, str(ROOT / "reviewer"))
import review as R
import review_work as W

CHAIN = 31337
PAYMENT = 1
CHECKS = (
    "payment_is_held", "reviewer_is_us", "order_is_the_one_paid_for",
    "recipient_matches_order", "amount_matches_order", "order_says_what_is_bought",
    "criteria_are_stated", "payer_is_not_recipient", "time_left_to_deliver",
    "check_is_the_one_in_the_order", "work_passes_the_check",
)


def digest(data):
    return "0x" + hashlib.sha256(data).hexdigest()


def raw(text):
    return bytes.fromhex(text.removeprefix("0x"))


def send(sender, data, **fields):
    tx = R.rpc("eth_sendTransaction", {"from": sender, "data": data, "gas": hex(5_000_000), **fields})
    for _ in range(100):
        receipt = R.rpc("eth_getTransactionReceipt", tx)
        if receipt:
            assert receipt["status"] == "0x1"
            return receipt
        time.sleep(0.05)
    raise RuntimeError("No receipt from local Anvil")


def hold(order, public):
    payer = to_checksum_address(R.rpc("eth_accounts")[0])
    artifact = ROOT / "out/CheckedPayments.sol/CheckedPayments.json"
    code = json.loads(artifact.read_bytes())["bytecode"]["object"]
    contract = to_checksum_address(send(payer, code)["contractAddress"])
    doc = json.loads(order)
    recipient, amount = to_checksum_address(doc["pay_to"]), int(doc["amount_wei"])
    expires = int(R.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16) + 600
    types = ["address", "bytes32", "bytes32", "uint64"]
    values = [recipient, raw(digest(order)), raw(digest(public)), expires]
    selector = keccak(b"hold(address,bytes32,bytes32,uint64)")[:4]
    send(payer, "0x" + (selector + encode(types, values)).hex(), to=contract, value=hex(amount))
    return contract, (payer.lower(), expires, 1, recipient.lower(), amount, *values[1:3])


def payment_at(contract, at):
    data = R.view(contract, "payments(uint256)", ["uint256"], [PAYMENT], at)
    return decode(["address", "uint64", "uint8", "address", "uint256", "bytes32", "bytes32"], data)


def check_signature(output, public, contract, block, approved):
    record = output["record"]
    canonical = json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    assert output["verdict"] == digest(canonical) and raw(output["public_key"]) == public
    verdict = raw(output["verdict"])
    if approved:
        assert "refusal_signature" not in output
        message = R.view(contract, "approvalDigest(uint256,bytes32)", ["uint256", "bytes32"],
                         [PAYMENT, verdict], block)
        assert len(message) == 32 and message == raw(output["approval_digest"])
        signature = raw(output["approval_signature"])
    else:
        assert "approval_signature" not in output and "approval_digest" not in output
        message = b"CheckedPayments.v1.refuse" + verdict
        assert len(message) == 57
        signature = raw(output["refusal_signature"])
    mldsa.MLDSA65PublicKey.from_public_bytes(public).verify(signature, message)


def exercise():
    order = (EXAMPLES / "order_paid.json").read_bytes()
    program = (EXAMPLES / "check.py").read_bytes()
    files = [(EXAMPLES / name).read_bytes() for name in ("work_good.py", "work_bad.py")]
    assert json.loads(order)["work_check"]["python_sha256"] == digest(program)
    assert json.loads(order) == json.loads(order + b"\n")
    key = mldsa.MLDSA65PrivateKey.generate()
    public = key.public_key().public_bytes_raw()
    contract, held = hold(order, public)
    payer, expires, _, recipient, amount, purpose, reviewer = held
    rows = []
    for left in (120, 119):
        R.rpc("evm_setNextBlockTimestamp", expires - left)
        R.rpc("evm_mine")
        block = R.rpc("eth_getBlockByNumber", "latest", False)
        at = block["number"]
        assert int(block["timestamp"], 16) == expires - left and payment_at(contract, at) == held
        for bad, other, reformatted in itertools.product((0, 1), repeat=3):
            ident = f"{bad}{other}{reformatted}{int(left == 119)}"
            supplied = order + b"\n" * reformatted
            checker = program + b"\n" * other
            work = files[bad]
            # Observe the actual sandbox call without substituting its return value.
            with patch.object(W, "run_check", wraps=W.run_check) as run:
                output = W.review(key, contract, PAYMENT, supplied, checker, work)
            if other:
                run.assert_not_called()
            else:
                run.assert_called_once_with(checker, work)

            expected = dict.fromkeys(CHECKS, True)
            expected["order_is_the_one_paid_for"] = not reformatted
            expected["time_left_to_deliver"] = left >= 120
            expected["check_is_the_one_in_the_order"] = not other
            expected["work_passes_the_check"] = not (other or bad)
            approved = all(expected.values())
            result = "not_run" if other else ("failed" if bad else "passed")
            rec = output["record"]
            assert len(rec["checks"]) == len(CHECKS)
            assert all(type(f["passed"]) is bool for f in rec["checks"])
            assert {f["name"]: f["passed"] for f in rec["checks"]} == expected, ident
            assert rec["type"] == "CheckedPayments.verdict.v2"
            assert rec["contract"] == contract and rec["chain_id"] == str(CHAIN)
            assert rec["payment_id"] == str(PAYMENT) and rec["payer"].lower() == payer
            assert rec["recipient"].lower() == recipient and rec["amount_wei"] == str(amount)
            assert raw(rec["purpose"]) == purpose and raw(rec["reviewer_key"]) == reviewer
            assert rec["expires"] == str(expires) and rec["read_at_block"] == str(int(at, 16))
            assert rec["order_sha256"] == digest(supplied) and rec["check_sha256"] == digest(checker)
            assert rec["work_sha256"] == digest(work) and rec["check_result"] == result
            assert rec["decision"] == ("approve" if approved else "refuse"), ident
            check_signature(output, public, contract, at, approved)
            print(ident, left, result, rec["decision"], ", ".join(k for k,v in expected.items() if not v))
            rows.append({"id": ident, "timestamp": int(block["timestamp"], 16),
                         "calls": run.call_count, "output": output})
        assert R.rpc("eth_blockNumber") == at and payment_at(contract, at) == held
    assert len(rows) == 16 and sum(r["output"]["record"]["decision"] == "approve" for r in rows) == 1
    return rows


def main():
    if not __debug__:
        raise SystemExit("Run without -O to keep the test assertions enabled")
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--evidence", type=Path, help="Write the local signed records to a new JSON file")
    dest = args.parse_args().evidence
    anvil = shutil.which("anvil") or str(Path.home() / ".foundry/bin/anvil")
    with socket.socket() as port:
        port.bind(("127.0.0.1", 0))
        number = port.getsockname()[1]
    R.RPC = f"http://127.0.0.1:{number}"
    os.environ["no_proxy"] = "127.0.0.1"
    start = 1_800_000_000 + secrets.randbelow(10_000_000)
    cmd = [anvil, "--host", "127.0.0.1", "--port", str(number), "--chain-id", str(CHAIN),
           "--timestamp", str(start), "--silent"]
    with subprocess.Popen(cmd, stdout=subprocess.DEVNULL) as node:
        try:
            for _ in range(100):
                if node.poll() is not None:
                    raise RuntimeError("Local Anvil stopped")
                try:
                    genesis = R.rpc("eth_getBlockByNumber", "latest", False)
                    break
                except OSError:
                    time.sleep(0.05)
            else:
                raise RuntimeError("Local Anvil did not start")
            assert int(R.rpc("eth_chainId"), 16) == CHAIN and genesis["number"] == "0x0"
            assert int(genesis["timestamp"], 16) == start
            rows = exercise()
        finally:
            node.terminate()
    if dest:
        with dest.open("x", encoding="utf-8", newline="\n") as f:
            json.dump(rows, f, sort_keys=True, indent=2)
            f.write("\n")
    print("16/16 linked reviews passed on a single local hold. No release or refund.")


if __name__ == "__main__":
    main()
