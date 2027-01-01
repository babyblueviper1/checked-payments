#!/usr/bin/env python3
"""The reviewer for orders whose work a program can judge. The payment checks are those of review.py; this adds the work.

  review_work.py check KEYFILE CONTRACT ID ORDER CHECK WORK

ORDER names the check before any money moves: "work_check": {"python_sha256": "0x..."}. CHECK is that Python file, WORK the delivered file.
The check runs as `python3 -I check.py work`, without network, in an empty sandbox, for at most 60 seconds.
Exit code 0 means the work passes, 10 means it does not, anything else (a crash, a timeout) means no answer. Only a pass can be approved.
A check that runs the delivered code must run it in a process of its own, or that code can end the check with a 0.
Needs Linux with bubblewrap (bwrap). Without it nothing runs and nothing is signed.
"""
import json, os, shutil, subprocess, sys, tempfile
import review as R
SECONDS, MEMORY, MAX_FILE = 60, 1 << 30, 5_000_000
SCOPE = {True: "The payment matches the order it names, and the delivered file passed the check program the order fixed before payment. Not checked: anything that program does not test, or that the buyer received the file.",
         False: "Not approved: at least one check failed, see checks. Not checked: anything the order's check program does not test, or that the buyer received the file."}

def run_check(check, work):
    """passed, failed or no_answer. The check and the work are read-only copies; the sandbox has no network, no home and no environment."""
    if not (shutil.which("bwrap") and shutil.which("prlimit")): raise RuntimeError("bwrap and prlimit are needed to run a check: nothing run, nothing signed")
    with tempfile.TemporaryDirectory() as T:
        for name, b in (("check.py", check), ("work", work)):
            with open(f"{T}/{name}", "wb") as f: f.write(b)
        ro = [a for d in ("/usr", "/lib", "/lib64", "/bin") if os.path.exists(d) for a in ("--ro-bind", d, d)]
        cmd = ["prlimit", f"--as={MEMORY}", f"--cpu={SECONDS}", "--nproc=256", "--fsize=50000000", "bwrap", *ro, "--ro-bind", T, "/job", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
               "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--clearenv", "--setenv", "PATH", "/usr/bin:/bin", "--chdir", "/tmp", "/usr/bin/python3", "-I", "/job/check.py", "/job/work"]
        if subprocess.run([*cmd[:-4], "/usr/bin/python3", "-I", "-c", "print('ready')"], capture_output=True, timeout=SECONDS).stdout != b"ready\n": raise RuntimeError("the sandbox does not start here: nothing run, nothing signed")
        try: code = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=SECONDS).returncode
        except subprocess.TimeoutExpired: code = None
    return {0: "passed", 10: "failed"}.get(code, "no_answer")

def named_check(order_bytes):
    try: o = json.loads(order_bytes, object_pairs_hook=R.no_twins); v = o["work_check"]["python_sha256"]
    except (ValueError, KeyError, TypeError): return None
    return v.lower() if isinstance(v, str) else None

def review(key, contract, i, order_bytes, check, work):
    if max(len(check), len(work)) > MAX_FILE: raise RuntimeError("a file is larger than 5 MB: nothing run, nothing signed")
    is_the_one = named_check(order_bytes) == R.hx(R.sha(check))
    result = run_check(check, work) if is_the_one else "not_run"          # never run a program the order did not name
    contract = R.to_checksum_address(contract); block = R.rpc("eth_getBlockByNumber", "latest", False); at, now = block["number"], int(block["timestamp"], 16); chain = int(R.rpc("eth_chainId"), 16)
    f = R.decode(["address", "uint64", "uint8", "address", "uint256", "bytes32", "bytes32"], R.view(contract, "payments(uint256)", ["uint256"], [i], at))
    p = dict(zip(("payer", "expires", "state", "to", "amount", "purpose", "reviewerKey"), f)); p["payer"], p["to"] = map(R.to_checksum_address, (p["payer"], p["to"]))
    pk = key.public_key().public_bytes_raw()
    C = R.checks(p, order_bytes, R.sha(pk), now) + [("check_is_the_one_in_the_order", is_the_one), ("work_passes_the_check", result == "passed")]; ok = all(x for _, x in C)
    record = {"type": "CheckedPayments.verdict.v2", "decision": "approve" if ok else "refuse", "chain_id": str(chain), "contract": contract, "payment_id": str(i), "payer": p["payer"], "recipient": p["to"],
              "amount_wei": str(p["amount"]), "purpose": R.hx(p["purpose"]), "order_sha256": R.hx(R.sha(order_bytes)), "check_sha256": R.hx(R.sha(check)), "work_sha256": R.hx(R.sha(work)), "check_result": result,
              "reviewer_key": R.hx(R.sha(pk)), "expires": str(p["expires"]), "read_at_block": str(int(at, 16)), "checks": [{"name": n, "passed": x} for n, x in C], "scope": SCOPE[ok]}
    v = R.sha(R.canon(record)); out = {"record": record, "verdict": R.hx(v), "public_key": R.hx(pk)}
    if not ok: return {**out, "refusal_signature": R.hx(key.sign(R.REFUSE + v))}
    d = R.approval_digest(chain, contract, i, p, v)
    if R.view(contract, "approvalDigest(uint256,bytes32)", ["uint256", "bytes32"], [i, v], at) != d: raise RuntimeError("the contract asks for another digest than the one computed here: nothing signed")
    return {**out, "approval_digest": R.hx(d), "approval_signature": R.hx(key.sign(d))}

if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) != 7 or a[0] != "check": sys.exit(__doc__)
    rd = lambda n: open(n, "rb").read(); r = review(R.load(a[1]), a[2], int(a[3]), rd(a[4]), rd(a[5]), rd(a[6]))
    print(json.dumps(r, indent=1, ensure_ascii=False)); sys.exit(r["record"]["decision"] != "approve")
