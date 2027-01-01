#!/usr/bin/env python3
"""The reviewer for work, end to end: orders with a check program, on a local chain (anvil, chain id 196, signature precompile mocked there). Needs bwrap. Run `forge build` first."""
import json, os, subprocess, sys, tempfile, time
H = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, H + "/reviewer"); PORT = "8598"; os.environ["XLAYER_RPC"] = f"http://127.0.0.1:{PORT}"
import review as R, review_work as W
from eth_abi import encode
A = subprocess.Popen([os.path.expanduser("~/.foundry/bin/anvil"), "--port", PORT, "--chain-id", "196", "--silent"]); n = bad = 0
def ck(name, ok):
    global n, bad; n += 1; bad += not ok; print("ok  " if ok else "FAIL", name)
def send(frm, data, to=None, value=0):
    h = R.rpc("eth_sendTransaction", {"from": frm, "data": data, "value": hex(value), "gas": hex(5_000_000), **({"to": to} if to else {})})
    for _ in range(100):
        r = R.rpc("eth_getTransactionReceipt", h)
        if r: return r
        time.sleep(.05)
    raise RuntimeError("no receipt")
call = lambda sig, types, args: R.hx(R.keccak(sig.encode())[:4] + encode(types, args)); rd = lambda f: open(f"{H}/examples/work/{f}", "rb").read()
try:
    for _ in range(50):
        try: ACC = [R.to_checksum_address(x) for x in R.rpc("eth_accounts")]; break
        except Exception: time.sleep(.1)
    P, TO, OTHER = ACC[:3]; C = R.to_checksum_address(send(P, json.load(open(H + "/out/CheckedPayments.sol/CheckedPayments.json"))["bytecode"]["object"])["contractAddress"])
    R.rpc("anvil_setCode", "0x786C617965720000000000000000000000000100", "0x600160005260206000f3")
    with tempfile.TemporaryDirectory() as T: rk = R.keygen(T + "/k"); key = R.load(T + "/k")
    check, good, wrong = rd("check.py"), rd("work_good.py"), rd("work_bad.py"); amt = 10**15
    order = lambda **c: json.dumps({"pay_to": TO, "amount_wei": str(amt), "buy": "a duration parser", "criteria": ["passes the check program"], "work_check": {"python_sha256": R.hx(R.sha(check))}, **c}).encode()
    def hold(o, to=TO):
        now = int(R.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)
        send(P, call("hold(address,bytes32,bytes32,uint64)", ["address", "bytes32", "bytes32", "uint64"], [to, R.sha(o), bytes.fromhex(rk[2:]), now + 3600]), C, amt); return int(R.view(C, "count()", [], [], "latest").hex(), 16)
    failed = lambda r: [c["name"] for c in r["record"]["checks"] if not c["passed"]]; b = lambda x: bytes.fromhex(x[2:])
    def refused(name, r, why, result): ck(f"refused: {name} -> {failed(r)}, {r['record']['check_result']}", r["record"]["decision"] == "refuse" and failed(r) == why and r["record"]["check_result"] == result and "approval_signature" not in r)
    o = order(); i = hold(o); WP = ["work_passes_the_check"]
    refused("work that fails one case", W.review(key, C, i, o, check, wrong), WP, "failed")
    refused("no work at all", W.review(key, C, i, o, check, b""), WP, "failed")
    refused("work that ends its process with 0", W.review(key, C, i, o, check, b"import os; os._exit(0)"), WP, "failed")
    refused("work that prints a right answer and no tag", W.review(key, C, i, o, check, b"print('[\"x\", 45]')\nraise SystemExit(0)"), WP, "failed")
    refused("work that never ends", W.review(key, C, i, o, check, b"while True: pass"), WP, "failed")
    refused("another check than the order names", W.review(key, C, i, o, b"raise SystemExit(0)", wrong), ["check_is_the_one_in_the_order", *WP], "not_run")
    x = order(work_check=None); refused("an order that names no check", W.review(key, C, hold(x), x, check, good), ["check_is_the_one_in_the_order", *WP], "not_run")
    for name, prog in (("a check that crashes", b"1/0"), ("a check with another exit code", b"raise SystemExit(2)"), ("a check that kills itself", b"import os; os.kill(os.getpid(), 9)")):
        x = order(work_check={"python_sha256": R.hx(R.sha(prog))}); refused(name, W.review(key, C, hold(x), x, prog, good), WP, "no_answer")
    refused("good work, payment held for someone else", W.review(key, C, hold(o, to=OTHER), o, check, good), ["recipient_matches_order"], "passed")
    for name, prog in (("no network", b"import socket, sys\ntry: socket.create_connection(('1.1.1.1', 80), 3)\nexcept OSError: sys.exit(0)\nsys.exit(10)"), ("no files of the reviewer's machine", b"import os, sys\nsys.exit(10 if any(map(os.path.exists, ('/root', '/home', '/etc', '/var'))) else 0)"),
                       ("no environment", b"import os, sys\nsys.exit(0 if set(os.environ) <= {'PATH', 'PWD', 'LC_CTYPE'} else 10)"), ("the work can't be changed", b"import sys\ntry: open('/job/work', 'w')\nexcept OSError: sys.exit(0)\nsys.exit(10)")): ck("sandbox: " + name, W.run_check(prog, b"x") == "passed")
    r = W.review(key, C, i, o, check, good); rec = r["record"]; ck("good work approved", rec["decision"] == "approve" and rec["check_result"] == "passed" and rec["work_sha256"] == R.hx(R.sha(good)))
    ck("verdict is the digest of the record, which holds no numbers", R.sha(R.canon(rec)) == b(r["verdict"]) and not any(type(v) in (int, float) for v in rec.values()))
    before = int(R.rpc("eth_getBalance", TO, "latest"), 16); rel = call("release(uint256,bytes32,bytes,bytes)", ["uint256", "bytes32", "bytes", "bytes"], [i, b(r["verdict"]), b(r["public_key"]), b(r["approval_signature"])])
    ck("approval delivered, seller paid in full", send(OTHER, rel, C)["status"] == "0x1" and int(R.rpc("eth_getBalance", TO, "latest"), 16) - before == amt)
    refused("the same work sold twice on one payment", W.review(key, C, i, o, check, good), ["payment_is_held"], "passed")
finally: A.terminate()
print(f"{n - bad} of {n} pass"); sys.exit(bad > 0)
