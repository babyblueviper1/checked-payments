"""Opt-in capture for the upstream reviewer suite on 4ff2ada. Run on Linux.
A local Anvil instance handles the payment. Only the two precompile reads
and public network metadata can reach the X Layer endpoint.
"""
import argparse
import contextlib
from datetime import datetime, timezone
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import runpy
import socket
import sys
import urllib.request
from unittest.mock import patch

import cryptography

PIN = "4ff2adabd1f71d01dee735092cdbebf8ceb36e6c"
HOST = "rpc.xlayer.tech"
TARGET = "0x786c617965720000000000000000000000000100"
LOCAL = "http://127.0.0.1:8597"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def external(payload):
    connection = http.client.HTTPSConnection(HOST, timeout=20)
    try:
        connection.request("POST", "/", payload, headers={
            "Content-Type": "application/json", "User-Agent": "curl/8"})
        response = connection.getresponse()
        require(response.status == 200, "RPC returned HTTP " + str(response.status))
        raw = response.read(1_500_000)
    finally:
        connection.close()
    obj = json.loads(raw)
    require(obj.get("id") == 1 and obj.get("jsonrpc") == "2.0" and "result" in obj and "error" not in obj, "RPC error")
    return raw, obj["result"]


def metadata(method, args):
    require(method in ("eth_chainId", "eth_getBlockByNumber"), "unsupported metadata method")
    raw = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": args}).encode()
    return external(raw)[1]


def header(tag):
    h = metadata("eth_getBlockByNumber", [tag, False])
    return {"number": int(h["number"], 16), "hash": h["hash"], "time": int(h["timestamp"], 16)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--xlayer", required=True, action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    src = args.checkout.resolve()
    out = args.output.resolve()
    require(not out.exists() and out.parent.is_dir(), "use a new output file")
    test = src / "test/reviewer_test.py"
    reviewer = src / "reviewer/review.py"
    require(sha(test.read_bytes()) == "6f75ac1fcde4f2be9182879b5dbaaf6d5046499693e312a1c8b0ed315044a454", "test pin")
    require(sha(reviewer.read_bytes()) == "fbf6363728d88f87057ca1a8643b200f684b15442ee101c82a6adff33fbfdce6", "reviewer pin")
    artifact = json.loads((src / "out/CheckedPayments.sol/CheckedPayments.json").read_bytes())
    runtime = sha(bytes.fromhex(artifact["deployedBytecode"]["object"][2:]))
    require(runtime == "5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0", "runtime pin")
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("127.0.0.1", 8597))
    calls = []
    record = dict(commit=PIN, startedUTC=now(), python=sys.version.split()[0],
                  cryptography=cryptography.__version__, runtimeSHA256=runtime,
                  testSHA256=sha(test.read_bytes()), reviewerSHA256=sha(reviewer.read_bytes()),
                  endpoint="https://" + HOST, precompile=TARGET,
                  local="Anvil, chain ID 196, mocked signature precompile",
                  remote="Two eth_call signature checks on X Layer at latest", calls=calls)
    record["chainId"] = int(metadata("eth_chainId", []), 16)
    require(record["chainId"] == 196, "unexpected chain")
    record["opening"] = header("latest")
    local = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def capture(request, **kwargs):
        if request.full_url == LOCAL:
            return local.open(request, **kwargs)
        require(request.full_url == record["endpoint"] and len(calls) < 2, "unexpected external request")
        body = json.loads(request.data)
        require(set(body) == {"jsonrpc", "id", "method", "params"} and body["method"] == "eth_call", "reads only")
        tx, tag = body["params"]
        require(tag == "latest" and set(tx) == {"to", "data"} and tx["to"].lower() == TARGET, "precompile only")
        blob = bytes.fromhex(tx["data"][2:])
        require(len(blob) == 1952 + 3309 + 32, "unexpected input size")
        line = dict(startUTC=now(), tag=tag, method=body["method"], inputBytes=len(blob),
                    inputSHA256=sha(blob), requestSHA256=sha(request.data))
        raw, result = external(request.data)
        require(len(result) == 66 and int(result, 16) in (0, 1), "response must be one 32-byte word")
        line.update(endUTC=now(), responseSHA256=sha(raw), result=result)
        calls.append(line)
        return io.BytesIO(raw)

    stream = io.StringIO()
    code = None
    with patch("urllib.request.urlopen", new=capture), contextlib.redirect_stdout(stream):
        try:
            runpy.run_path(str(test), run_name="__main__")
        except SystemExit as end:
            code = end.code
    lines = stream.getvalue().splitlines()
    record.update(exitCode=code, checks=lines[:-1], summary=lines[-1], closing=header("latest"), endedUTC=now())
    with out.open("x", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(record, indent=2) + "\n")
    print(lines[-1], "network responses", [int(c["result"],16) for c in calls])
    print("Block observations", record["opening"]["number"], record["closing"]["number"])
    require(code == 0 and len(lines) == 22 and lines[-1] == "21 of 21 pass", "check failed")
    require([int(c["result"],16) for c in calls] == [1,0], "precompile results")


if __name__ == "__main__":
    main()
