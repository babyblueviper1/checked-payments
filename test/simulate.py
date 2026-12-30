#!/usr/bin/env python3
"""CheckedPayments against X Layer mainnet's real ML-DSA-65 precompile, by eth_call with state overrides: nothing is sent, no key with money is used."""
import json, hashlib, os, subprocess, time, urllib.request
from cryptography.hazmat.primitives.asymmetric import mldsa
H = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); RPC = os.environ.get("XLAYER_RPC", "https://rpc.xlayer.tech")
CAST = os.environ.get("CAST", os.path.expanduser("~/.foundry/bin/cast"))
art = lambda n: json.load(open(f"{H}/out/{n}.sol/{n}.json")); code = lambda n: art(n)["deployedBytecode"]["object"]; errs = {v: k for n in ("CheckedPayments",) for k, v in ((e, subprocess.run([CAST, "sig", e], capture_output=True, text=True).stdout.strip()) for e in ("BadInput()", "NotHeld()", "NotPayer()", "TooEarly()", "TooLate()", "WrongReviewer()", "BadSignature()", "TransferFailed()"))}
V, D = "0x000000000000000000000000000000000000c0de", "0x000000000000000000000000000000000000d41e"
def rpc(m, p):
    b = json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode()
    for k in range(4):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(RPC, b, {"content-type": "application/json", "user-agent": "curl/8"}), timeout=20))
        except Exception as e:
            if k == 3: raise
            time.sleep(1.5)
def call(data): return rpc("eth_call", [{"to": D, "data": data, "gas": "0x2dc6c0"}, "latest", {V: {"code": code("CheckedPayments")}, D: {"code": code("Driver"), "balance": hex(10**18)}}])
enc = lambda sig, *a: subprocess.run([CAST, "calldata", sig, *a], capture_output=True, text=True, check=True).stdout.strip()
key = lambda: (lambda k: (k, k.public_key().public_bytes_raw()))(mldsa.MLDSA65PrivateKey.generate())
hx = lambda b: "0x" + b.hex(); sha = lambda b: hashlib.sha256(b).digest()
k, pk = key(); k2, pk2 = key(); TO, TO2 = "0x00000000000000000000000000000000000b0b01", "0x00000000000000000000000000000000000b0b02"
pur, ver, now = hx(sha(b"buy 1 report; criteria: 10 pages, 5 sources")), hx(sha(b"full verdict record")), int(time.time())
base = dict(to=TO, purpose=pur, rk=hx(sha(pk)), exp=now + 3600, verdict=ver, amt=10**15, skip=0)
def digest(**c): a = {**base, **c}; r = call(enc("digest(address,bytes32,bytes32,uint64,bytes32,uint256,uint256)", *(str(a[x]) for x in ("to", "purpose", "rk", "exp", "verdict", "amt", "skip")))); return bytes.fromhex(r["result"][2:])
def run(sig, p=pk, mode=0, **c):
    a = {**base, **c}; t = "(" + ",".join(str(a[x]) for x in ("to", "purpose", "rk", "exp", "verdict", "amt", "skip")) + f",{mode})"
    r = call(enc("run((address,bytes32,bytes32,uint64,bytes32,uint256,uint256,uint8),bytes,bytes)", t, hx(p), hx(sig)))
    if "error" in r: d = str(r["error"].get("data") or ""); return errs.get(d[:10], "error " + str(r["error"])[:160])
    x = r["result"][2:]; return int(x[:64], 16), int(x[64:128], 16)
good = k.sign(digest()); flip = lambda b, i: b[:i] + bytes([b[i] ^ 1]) + b[i + 1:]; n = bad = 0
def ck(name, got, want):
    global n, bad; ok = got == want if isinstance(want, str) else isinstance(got, tuple) and got[0] == want; n += 1; bad += not ok; print("ok  " if ok else "FAIL", name, "->", got)
ck("approved payment is paid in full", run(good), 10**15)
ck("one changed bit in the signature", run(flip(good, 100)), "BadSignature()")
ck("signed by another reviewer, own key shown", run(k2.sign(digest()), pk2), "WrongReviewer()")
ck("signed by another reviewer, right key shown", run(k2.sign(digest())), "BadSignature()")
ck("approval used for another recipient", run(good, to=TO2), "BadSignature()")
ck("approval used for a larger amount", run(good, amt=2 * 10**15), "BadSignature()")
ck("approval used for another purpose", run(good, purpose=hx(sha(b"something else"))), "BadSignature()")
ck("approval with another verdict record", run(good, verdict=hx(sha(b"other record"))), "BadSignature()")
ck("approval used on the next, equal payment", run(good, skip=1), "BadSignature()")
ck("approval used after a longer expiry was set", run(good, exp=now + 7200), "BadSignature()")
ck("same approval used twice", run(good, mode=1), "NotHeld()")
ck("no signature at all", run(b""), "BadSignature()")
ck("signature one byte short", run(good[:-1]), "BadSignature()")
ck("refund before the expiry", run(good, mode=2), "TooEarly()")
ck("payment held with a past expiry", run(good, exp=now - 10), "BadInput()")
print(f"{n - bad} of {n} pass, X Layer block {int(rpc('eth_blockNumber', [])['result'], 16)}"); raise SystemExit(bad > 0)
