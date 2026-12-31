#!/usr/bin/env python3
"""The reviewer end to end on a local chain (anvil, chain id 196, signature precompile mocked there), and its real signature checked by X Layer mainnet's own precompile. Run `forge build` first."""
import json, os, subprocess, sys, tempfile, time
H = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, H + "/reviewer"); PORT = "8597"; LOCAL = f"http://127.0.0.1:{PORT}"; os.environ["XLAYER_RPC"] = LOCAL
import review as R
from eth_abi import encode
FB = os.path.expanduser("~/.foundry/bin/"); A = subprocess.Popen([FB + "anvil", "--port", PORT, "--chain-id", "196", "--silent"]); n = bad = 0
def ck(name, ok):
    global n, bad; n += 1; bad += not ok; print("ok  " if ok else "FAIL", name)
def send(frm, data, to=None, value=0):
    t = {"from": frm, "data": data, "value": hex(value), "gas": hex(5_000_000), **({"to": to} if to else {})}
    h = R.rpc("eth_sendTransaction", t)
    for _ in range(100):
        r = R.rpc("eth_getTransactionReceipt", h)
        if r: return r
        time.sleep(.05)
    raise RuntimeError("no receipt")
call = lambda sig, types, args: R.hx(R.keccak(sig.encode())[:4] + encode(types, args))
try:
    for _ in range(50):
        try: ACC = [R.to_checksum_address(x) for x in R.rpc("eth_accounts")]; break
        except Exception: time.sleep(.1)
    P, TO, OTHER = ACC[:3]; art = json.load(open(H + "/out/CheckedPayments.sol/CheckedPayments.json")); C = R.to_checksum_address(send(P, art["bytecode"]["object"])["contractAddress"])
    R.rpc("anvil_setCode", "0x786C617965720000000000000000000000000100", "0x600160005260206000f3")      # answers 1: here only the money path is tested
    with tempfile.TemporaryDirectory() as T: rk = R.keygen(T + "/k"); key = R.load(T + "/k"); ck("key file is private", os.stat(T + "/k").st_mode & 0o77 == 0)
    amt = 10**15; order = lambda **c: json.dumps({"pay_to": TO, "amount_wei": str(amt), "buy": "one report", "criteria": ["10 pages", "5 sources"], **c}).encode()
    def hold(o, to=TO, value=amt, k=rk, left=3600, purpose=None):
        now = int(R.rpc("eth_getBlockByNumber", "latest", False)["timestamp"], 16)
        send(P, call("hold(address,bytes32,bytes32,uint64)", ["address", "bytes32", "bytes32", "uint64"], [to, purpose or R.sha(o), bytes.fromhex(k[2:]), now + left]), C, value); return int(R.view(C, "count()", [], [], "latest").hex(), 16)
    failed = lambda r: [c["name"] for c in r["record"]["checks"] if not c["passed"]]
    def refused(name, r, why): ck(f"refused: {name} -> {failed(r)}", r["record"]["decision"] == "refuse" and why in failed(r) and "approval_signature" not in r and "approval_digest" not in r and r["record"]["scope"].startswith("Not approved") and "matches" not in r["record"]["scope"])
    o = order(); i = hold(o); r = R.review(key, C, i, o); b = lambda x: bytes.fromhex(x[2:]); ck("good payment approved", r["record"]["decision"] == "approve" and not failed(r))
    ck("verdict is the digest of the record", R.sha(R.canon(r["record"])) == b(r["verdict"]))
    before = int(R.rpc("eth_getBalance", TO, "latest"), 16); rel = call("release(uint256,bytes32,bytes,bytes)", ["uint256", "bytes32", "bytes", "bytes"], [i, b(r["verdict"]), b(r["public_key"]), b(r["approval_signature"])])
    ck("approval delivered, recipient paid in full", send(OTHER, rel, C)["status"] == "0x1" and int(R.rpc("eth_getBalance", TO, "latest"), 16) - before == amt)
    refused("already paid", R.review(key, C, i, o), "payment_is_held"); refused("payment that does not exist", R.review(key, C, 999, o), "payment_is_held")
    refused("held for another recipient", R.review(key, C, hold(o, to=OTHER), o), "recipient_matches_order"); refused("other amount than the order", R.review(key, C, hold(o, value=2 * amt), o), "amount_matches_order")
    j = hold(o); refused("another order shown to the reviewer", R.review(key, C, j, order(buy="two reports")), "order_is_the_one_paid_for"); refused("one space added to the order", R.review(key, C, j, o + b" "), "order_is_the_one_paid_for")
    x = order(criteria=[]); refused("no criteria", R.review(key, C, hold(x), x), "criteria_are_stated"); x = order(buy=" "); refused("does not say what is bought", R.review(key, C, hold(x), x), "order_says_what_is_bought")
    x = b"pay Bob"; refused("order that is not JSON", R.review(key, C, hold(x), x), "recipient_matches_order"); x = b'{"amount_wei": "1", ' + o[1:]; refused("amount given twice", R.review(key, C, hold(x), x), "amount_matches_order")
    x = order(amount_wei=amt); refused("amount as a number, not text", R.review(key, C, hold(x), x), "amount_matches_order"); x = order(pay_to=P); refused("payer pays itself", R.review(key, C, hold(x, to=P), x), "payer_is_not_recipient")
    refused("another reviewer was chosen", R.review(key, C, hold(o, k="0x" + "11" * 32), o), "reviewer_is_us"); refused("too little time left", R.review(key, C, hold(o, left=60), o), "time_left_to_deliver")
    z = R.review(key, C, hold(o, to=OTHER), o); pub = key.public_key(); pub.verify(b(z["refusal_signature"]), R.REFUSE + b(z["verdict"])); ck("refusal is signed, over bytes that are never a 32-byte approval digest", len(R.REFUSE + b(z["verdict"])) != 32)
    R.RPC = "https://rpc.xlayer.tech"; pre = lambda s, d: int(R.rpc("eth_call", {"to": "0x786C617965720000000000000000000000000100", "data": "0x" + r["public_key"][2:] + s[2:] + d[2:]}, "latest") or "0x0", 16)
    ck("X Layer mainnet accepts the approval signature", pre(r["approval_signature"], r["approval_digest"]) == 1)
    dz = R.hx(R.approval_digest(196, C, int(z["record"]["payment_id"]), {"payer": z["record"]["payer"], "to": z["record"]["recipient"], "amount": int(z["record"]["amount_wei"]), "purpose": b(z["record"]["purpose"]), "reviewerKey": b(rk), "expires": int(z["record"]["expires"])}, b(z["verdict"])))
    ck("X Layer mainnet rejects a refusal used as an approval", pre(z["refusal_signature"], dz) == 0)
    import re, pathlib
    m = (pathlib.Path(__file__).parent.parent / "CLAIMS.md").read_text(); e = re.search(r"```\n(\{.*?\})\n```", m, re.S)[1].encode(); v = R.sha(e)
    ck("the claim list's example record is canonical and its digests are right", R.canon(json.loads(e)) == e and R.hx(v) in m and R.hx(R.REFUSE + v) in m)
finally: A.terminate()
print(f"{n - bad} of {n} pass"); sys.exit(bad > 0)
