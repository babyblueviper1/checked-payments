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
