"""Check the recorded runs offline. --rules also runs the pinned reviewer functions."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PIN = "4ff2adabd1f71d01dee735092cdbebf8ceb36e6c"
RUNTIME = "5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0"


def check(ok, label):
    if not ok:
        raise ValueError(label)


def read(name):
    return json.loads((HERE / name).read_bytes())


def verify_run():
    for line in (HERE / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        expected, path = line.split("  ", 1)
        check(sha256((HERE / path).read_bytes()).hexdigest() == expected, path)
    run = read("reviewer-run.json")
    check(run["commit"] == PIN and run["runtimeSHA256"] == RUNTIME, "revision")
    check(run["chainId"] == 196 and run["endpoint"] == "https://rpc.xlayer.tech", "network")
    check(run["precompile"] == "0x786c617965720000000000000000000000000100", "target")
    check(run["exitCode"] is False and run["summary"] == "21 of 21 pass", "suite exit")
    check(len(run["checks"]) == 21 and all(s.startswith("ok   ") for s in run["checks"]), "cases")
    check(run["checks"][-2:] == [
        "ok   X Layer mainnet accepts the approval signature",
        "ok   X Layer mainnet rejects a refusal used as an approval",
    ], "remote check order")
    check(len(run["calls"]) == 2, "RPC count")
    previous = run["startedUTC"]
    for row, expected in zip(run["calls"], (1, 0)):
        check(row["tag"] == "latest" and row["method"] == "eth_call", "RPC method")
        check(row["inputBytes"] == 5293 and row["result"] == f"0x{expected:064x}", "RPC result")
        check(previous <= row["startUTC"] <= row["endUTC"] <= run["endedUTC"], "call times")
        previous = row["endUTC"]
        for field in ("inputSHA256", "requestSHA256", "responseSHA256"):
            check(re.fullmatch("[0-9a-f]{64}", row[field]), field)
    check(run["opening"]["number"] <= run["closing"]["number"], "observed block order")
    fixture = read("local/abi-example.json")
    for seq in ("01", "02"):
        local = read(f"local/reviewer-{seq}.json")
        check(local["externalRPC"] is False and local["commit"] == PIN, "local context")
        check(local["runtimeSHA256"] == RUNTIME and local["originalLocalPassed"] == 19, "local run")
        check(local["originalLocalCases"] == run["checks"][:19], "local case lines")
        check(local["localOnlySignatureChecks"] == {
            "approvalAccepted": True, "refusalAsApprovalAccepted": False}, "library results")
        extra = local["supplemental"]
        check(extra["priorFixtureDigest"] == fixture["pythonKeccak"] == fixture["solidityDigest"], "digest")
        check(extra["reviewerChecksBySecondsRemaining"] == {
            "119": {"passed": 8, "failed": ["time_left_to_deliver"]},
            "120": {"passed": 9, "failed": []}}, "time rule")
    print("Archive OK. Same 19 local lines across 3 runs. Recorded X Layer words 1, 0.")
    return run, fixture


def run_rules(run, fixture):
    for name, field in [("reviewer/review.py", "reviewerSHA256"), ("test/reviewer_test.py", "testSHA256")]:
        check(sha256((ROOT / name).read_bytes()).hexdigest() == run[field], f"use {PIN} for {name}")
    sys.path.insert(0, str(ROOT / "reviewer"))
    import review

    data = {field["name"]: field["value"] for field in fixture["fields"]}

    def raw(name):
        return bytes.fromhex(data[name][2:])

    pay = dict(payer=data["payer"], to=data["recipient"], amount=data["amount"],
               purpose=raw("purpose"), reviewerKey=raw("reviewerKey"), expires=data["expires"])
    digest = review.approval_digest(data["chainId"], data["contract"], data["id"], pay, raw("verdict"))
    check(review.hx(digest) == fixture["solidityDigest"], "reviewer digest")
    order = json.dumps(dict(pay_to=data["recipient"], amount_wei=str(data["amount"]),
                            buy="sample report", criteria=["10 pages"])).encode()
    held = dict(pay, state=1, purpose=review.sha(order))
    for left, expected in [(119, ["time_left_to_deliver"]), (120, [])]:
        checks = review.checks(held, order, held["reviewerKey"], held["expires"] - left)
        check(len(checks) == 9 and [key for key, ok in checks if not ok] == expected, f"{left}s")
    print("Recomputed the ABI digest and 119 s / 120 s decisions locally.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rules", action="store_true")
    args = parser.parse_args()
    live, vector = verify_run()
    if args.rules:
        run_rules(live, vector)
