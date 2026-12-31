#!/usr/bin/env python3
"""The independent reviewer for CheckedPayments.

  review.py keygen KEYFILE                 make an ML-DSA-65 key (file mode 600), print the reviewerKey to use in hold()
  review.py check KEYFILE CONTRACT ID ORDER   read the held payment from the chain, compare it with the order, write the verdict

ORDER is the exact file whose sha256 the payer put in `purpose`: JSON with "pay_to", "amount_wei", "buy" and "criteria".
Every fact comes from the chain or from that file, never from the caller. An approval is signed only if every check passes.
A refusal is signed over other bytes ("CheckedPayments.v1.refuse" + record digest), so it can never release money.
"""
import hashlib, json, os, sys, time, urllib.request
from cryptography.hazmat.primitives.asymmetric import mldsa
from eth_abi import decode, encode
from eth_utils import keccak, to_checksum_address
RPC = os.environ.get("XLAYER_RPC", "https://rpc.xlayer.tech"); MIN_LEFT = 120      # seconds that must be left to deliver an approval
DOMAIN = keccak(b"CheckedPayments.v1.approve"); REFUSE = b"CheckedPayments.v1.refuse"
sha = lambda b: hashlib.sha256(b).digest(); hx = lambda b: "0x" + b.hex()
canon = lambda o: json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()      # strings, booleans and lists only: no floats

def rpc(m, *p):
    b = json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": list(p)}).encode()
    r = json.load(urllib.request.urlopen(urllib.request.Request(RPC, b, {"content-type": "application/json", "user-agent": "curl/8"}), timeout=20))
    if "error" in r: raise RuntimeError(f"{m}: {r['error']}")
    return r["result"]
def view(to, sig, types, args, block): return bytes.fromhex(rpc("eth_call", {"to": to, "data": hx(keccak(sig.encode())[:4] + encode(types, args))}, block)[2:])

def load(path): return mldsa.MLDSA65PrivateKey.from_seed_bytes(bytes.fromhex(open(path).read().strip()))
def keygen(path):
    k = mldsa.MLDSA65PrivateKey.generate(); fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f: f.write(k.private_bytes_raw().hex())
    return hx(sha(k.public_key().public_bytes_raw()))

def approval_digest(chain, contract, i, p, verdict):
    return keccak(encode(["bytes32", "uint256", "address", "uint256", "address", "address", "uint256", "bytes32", "bytes32", "uint64", "bytes32"],
                         [DOMAIN, chain, contract, i, p["payer"], p["to"], p["amount"], p["purpose"], p["reviewerKey"], p["expires"], verdict]))

def no_twins(pairs):
    d = dict(pairs)
    if len(d) != len(pairs): raise ValueError("a name appears twice in the order")
    return d
def checks(p, order_bytes, my_key, now):
    """(name, passed) for each check. Pure: the same inputs always give the same answer."""
    try: o = json.loads(order_bytes, object_pairs_hook=no_twins); o = o if isinstance(o, dict) else {}
    except ValueError: o = {}
    s = lambda k: o.get(k) if isinstance(o.get(k), str) else ""
    crit = o.get("criteria")
    return [("payment_is_held", p["state"] == 1), ("reviewer_is_us", p["reviewerKey"] == my_key), ("order_is_the_one_paid_for", sha(order_bytes) == p["purpose"]),
            ("recipient_matches_order", s("pay_to").lower() == p["to"].lower()), ("amount_matches_order", s("amount_wei") == str(p["amount"])),
            ("order_says_what_is_bought", bool(s("buy").strip())), ("criteria_are_stated", isinstance(crit, list) and bool(crit) and all(isinstance(c, str) and c.strip() for c in crit)),
            ("payer_is_not_recipient", p["payer"].lower() != p["to"].lower()), ("time_left_to_deliver", p["expires"] - now >= MIN_LEFT)]

SCOPE = {True: "The payment matches the order it names. Not checked: whether what was bought is delivered or meets the criteria.",
         False: "Not approved: at least one check failed, see checks. Not checked: whether what was bought is delivered or meets the criteria."}
def review(key, contract, i, order_bytes):
    contract = to_checksum_address(contract); block = rpc("eth_getBlockByNumber", "latest", False); at = block["number"]; now = int(block["timestamp"], 16); chain = int(rpc("eth_chainId"), 16)
    f = decode(["address", "uint64", "uint8", "address", "uint256", "bytes32", "bytes32"], view(contract, "payments(uint256)", ["uint256"], [i], at))
    p = dict(zip(("payer", "expires", "state", "to", "amount", "purpose", "reviewerKey"), f)); p["payer"], p["to"] = map(to_checksum_address, (p["payer"], p["to"]))
    pk = key.public_key().public_bytes_raw(); C = checks(p, order_bytes, sha(pk), now); ok = all(x for _, x in C)
    record = {"type": "CheckedPayments.verdict.v1", "decision": "approve" if ok else "refuse", "chain_id": str(chain), "contract": contract, "payment_id": str(i), "payer": p["payer"], "recipient": p["to"],
              "amount_wei": str(p["amount"]), "purpose": hx(p["purpose"]), "order_sha256": hx(sha(order_bytes)), "reviewer_key": hx(sha(pk)), "expires": str(p["expires"]), "read_at_block": str(int(at, 16)),
              "checks": [{"name": n, "passed": x} for n, x in C], "scope": SCOPE[ok]}
    v = sha(canon(record)); out = {"record": record, "verdict": hx(v), "public_key": hx(pk)}
    if not ok: return {**out, "refusal_signature": hx(key.sign(REFUSE + v))}
    d = approval_digest(chain, contract, i, p, v)
    if view(contract, "approvalDigest(uint256,bytes32)", ["uint256", "bytes32"], [i, v], at) != d: raise RuntimeError("the contract asks for another digest than the one computed here: nothing signed")
    return {**out, "approval_digest": hx(d), "approval_signature": hx(key.sign(d))}

if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 2 and a[0] == "keygen": print(keygen(a[1]))
    elif len(a) == 5 and a[0] == "check": r = review(load(a[1]), a[2], int(a[3]), open(a[4], "rb").read()); print(json.dumps(r, indent=1, ensure_ascii=False)); sys.exit(r["record"]["decision"] != "approve")
    else: sys.exit(__doc__)
