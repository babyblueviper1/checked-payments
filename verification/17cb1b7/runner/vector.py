"""Positive interoperability fixture for the documented approvalDigest ABI.
Synthetic public inputs only. No signatures or network calls.
"""
from pathlib import Path
import hashlib, json, sys
from eth_abi import encode, decode
from eth_utils import keccak
from eth.constants import ZERO_ADDRESS, BLANK_ROOT_HASH
from eth.db.atomic import AtomicDB
from eth.vm.forks.cancun.state import CancunState
from eth.vm.forks.cancun.computation import CancunComputation
from eth.vm.execution_context import ExecutionContext
from eth.vm.message import Message
from eth.vm.transaction_context import BaseTransactionContext

def deny_network(event, args):
    if event.startswith("socket."):
        raise RuntimeError("offline fixture")
sys.addaudithook(deny_network)
base = Path(__file__).resolve().parents[1]
artifact = json.loads((base / "source/out/CheckedPayments.sol/CheckedPayments.json").read_bytes())
runtime = bytes.fromhex(artifact["deployedBytecode"]["object"].removeprefix("0x"))
if hashlib.sha256(runtime).hexdigest() != "5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0":
    raise ValueError("unexpected compiled runtime")
contract, payer, recipient = (bytes([a])*20 for a in (0xdd,0xaa,0xee))
chain, expiry, amount = 31337, 1800000000, 10**15
purpose, key_id, verdict = [hashlib.sha256(label).digest() for label in
    [b"example purpose", b"synthetic reviewer identifier", b"example verdict"]]
domain = keccak(text="CheckedPayments.v1.approve")
pid = 1
names = ["domain","chainId","contract","id","payer","recipient","amount","purpose","reviewerKey","expires","verdict"]
types = ["bytes32","uint256","address","uint256","address","address","uint256","bytes32","bytes32","uint64","bytes32"]
values = [domain,chain,contract,pid,payer,recipient,amount,purpose,key_id,expiry,verdict]
encoded = encode(types,values)
expected = keccak(encoded)
ctx = ExecutionContext(ZERO_ADDRESS, expiry-120, 1, 0, bytes(32), 30_000_000, (), chain, 0, 0)
state = CancunState(AtomicDB(),ctx,BLANK_ROOT_HASH)
state.set_code(contract,runtime)
state.set_balance(payer,5*amount)
def call(name, typ, args, value, static=False):
    selector = keccak(text=name+"("+",".join(typ)+")")[:4]
    data = selector + encode(typ,args)
    msg = Message(gas=3_000_000,to=contract,sender=payer,value=value,data=data,code=runtime,is_static=static)
    result = CancunComputation.apply_message(state,msg,BaseTransactionContext(0,payer))
    if result.is_error:
        raise RuntimeError(name)
    return result.output
held = call("hold", ["address","bytes32","bytes32","uint64"], [recipient,purpose,key_id,expiry], amount)
if decode(["uint256"],held) != (pid,):
    raise ValueError("unexpected id")
actual = call("approvalDigest",["uint256","bytes32"],[pid,verdict],0,True)
print(json.dumps(dict(scope="synthetic ABI example only, local Cancun, identifier is a stand-in, no signature",
    fields=[dict(name=n, type=t, value=("0x"+v.hex() if isinstance(v,bytes) else v)) for n,t,v in zip(names,types,values)],
    abiLength=len(encoded),pythonKeccak="0x"+expected.hex(),solidityDigest="0x"+actual.hex(),match=expected==actual),indent=2))
if actual != expected:
    raise SystemExit(1)
