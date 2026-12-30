"""Local conformance run for the pinned upstream simulator only.
No network. All contract calls run on py-evm Cancun. Real public-key
verification from cryptography. This is NOT an X Layer node or deployment.
"""
import contextlib, hashlib, io, json, os, pathlib, runpy, sys, time
from unittest.mock import patch
from cryptography.hazmat.primitives.asymmetric import mldsa
from cryptography.exceptions import InvalidSignature
from eth.constants import BLANK_ROOT_HASH, ZERO_ADDRESS
from eth.db.atomic import AtomicDB
from eth.vm.forks.cancun.computation import CancunComputation
from eth.vm.forks.cancun.state import CancunState
from eth.vm.execution_context import ExecutionContext
from eth.vm.message import Message
from eth.vm.transaction_context import BaseTransactionContext
from eth.exceptions import Revert

ROOT = pathlib.Path(__file__).resolve().parents[1]
INPUT = ROOT / "source/test/simulate.py"
EXPECT = "db8b5cdbf074f563ca78e8e1fce6781fb6df30beba163ffa0e44b2c0b6a898fe"
if hashlib.sha256(INPUT.read_bytes()).hexdigest() != EXPECT:
    raise RuntimeError("Wrong simulator version")
URL = "http://offline.invalid/"
os.environ["XLAYER_RPC"] = URL
os.environ["CAST"] = str(pathlib.Path.home()/".foundry/bin/cast")
PINNED = json.loads((ROOT / "evidence/logs/foundry-summary.json").read_text())["compiledRuntime"]
EXPECTED = {v["sha256"] for v in PINNED.values()}
bhex = lambda x: bytes.fromhex(x.removeprefix("0x"))
address = bhex("786c617965720000000000000000000000000100")
seen, calls = [], []
START = int(time.time())

# Public input/output convention and reference gas estimate only. See
# https://github.com/okx/xlayer-sdk/blob/31161954c8c279276aecb7c260dc286ca70750cb/pqc/rust/ml-dsa/src/precompile.rs
def verify(computation):
    data = bytes(computation.msg.data)
    if len(data) < 1952 + 3309:
        raise RuntimeError("Outside the local adapter's input format")
    msg = data[5261:]
    computation.consume_gas(9000 + 6 * ((len(msg)+31)//32), reason="SDK estimate")
    public_key = mldsa.MLDSA65PublicKey.from_public_bytes(data[:1952])
    try:
        public_key.verify(data[1952:5261],msg)
        ok = True
    except InvalidSignature:
        ok = False
    seen.append(ok)
    computation.output = int(ok).to_bytes(32, "big")
    return computation

class LocalComputation(CancunComputation):
    _precompiles = dict(CancunComputation.get_precompiles())
    _precompiles[address] = verify

class LocalState(CancunState):
    computation_class = LocalComputation

def execute(params):
    tx,tag,overrides = params
    if tag != "latest" or len(overrides) != 2:
        raise RuntimeError("Unexpected simulation request")
    ctx=ExecutionContext(ZERO_ADDRESS, START, 0, 0, bytes(32), 30_000_000, (), 196, 0, 0)
    state=LocalState(AtomicDB(),ctx, BLANK_ROOT_HASH)
    loaded=set()
    for addr,fields in overrides.items():
        raw=bhex(fields["code"])
        loaded.add(hashlib.sha256(raw).hexdigest())
        state.set_code(bhex(addr),raw)
        state.set_balance(bhex(addr),int(fields.get("balance","0x0"),16))
    if loaded!=EXPECTED:
        raise RuntimeError("Unexpected runtime bytecode")
    dest=bhex(tx['to'])
    data=bhex(tx['data'])
    msg=Message(gas=int(tx["gas"],16),to=dest,sender=ZERO_ADDRESS,
                value=0,data=data,code=state.get_code(dest))
    count=len(seen)
    result=LocalComputation.apply_message(state,msg,BaseTransactionContext(0,ZERO_ADDRESS))
    record={"invocation":len(calls)+1,"returned":not result.is_error,
            "verifications":seen[count:],"output_bytes":len(result.output)}
    calls.append(record)
    if result.is_error:
        if not isinstance(result.error,Revert):
            raise RuntimeError("EVM error: "+type(result.error).__name__)
        return {"error":{"code":3,"message":"execution reverted","data":"0x"+result.output.hex()}}
    return {"result":"0x"+result.output.hex()}

def in_memory(request, **kwargs):
    if request.full_url!=URL:
        raise RuntimeError("External request forbidden")
    obj=json.loads(request.data)
    if obj["method"]=="eth_blockNumber":
        result={"result":"0x0"} # local sentinel only
    elif obj["method"]=="eth_call":
        result=execute(obj["params"])
    else:
        raise RuntimeError("Unexpected method")
    return io.BytesIO(json.dumps(dict(result,id=obj["id"],jsonrpc="2.0")).encode())

def deny_network(event,args):
    if event.startswith("socket."):
        raise RuntimeError("The local adapter has no network access")
sys.addaudithook(deny_network)
buffer=io.StringIO()
rc=None
with patch("urllib.request.urlopen",new=in_memory), contextlib.redirect_stdout(buffer):
    try:
        runpy.run_path(str(INPUT),run_name="__main__")
    except SystemExit as end:
        rc=int(end.code)
lines=buffer.getvalue().splitlines()
# Omit the stock banner that would incorrectly suggest a public chain.
outcome=lines[-1].partition(", X Layer block")[0]
rows=lines[:-1]
passed=sum(s.startswith("ok ") for s in rows)
record={"scope":"offline only, Cancun py-evm and local cryptography ML-DSA-65 adapter",
    "blockNumber":None, "chainIdForSimulation":196,"network":False,
    "timestampUtc":START,"finishedUtc":int(time.time()),
    "simulatorSHA256":EXPECT, "sourceExit":rc, "summary":outcome, "checks":rows,
    "passed":passed,"total":len(rows),"calls":calls,"verifierCalls":len(seen),
    "validVerifications":sum(seen),"rejectedVerifications":len(seen)-sum(seen)}
print(json.dumps(record,indent=2))
if not (rc==0 and passed==len(rows)==15 and outcome=="15 of 15 pass" and any(seen) and not all(seen)):
    raise SystemExit(1)
