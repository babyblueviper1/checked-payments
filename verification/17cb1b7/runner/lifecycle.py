"""Offline acceptance trace with three specified lifecycle examples.
Use the pinned compiled runtime. Independent of the upstream Driver harness.
Every new state object uses the previous call's persisted state root.
All accounts are ephemeral. Nothing is sent to a network or logged as signed bytes.
"""
import json, hashlib, os, sys, time
from pathlib import Path
from eth_abi import encode, decode
from eth_keys import keys
from eth_utils import keccak
from eth.vm.forks.cancun import CancunVM
from eth.db.atomic import AtomicDB
from eth.vm.execution_context import ExecutionContext
from eth.vm.message import Message
from eth.vm.transaction_context import BaseTransactionContext
from eth.constants import ZERO_ADDRESS, BLANK_ROOT_HASH
from eth.exceptions import Revert
from cryptography.hazmat.primitives.asymmetric import mldsa

here=Path(__file__).resolve().parent
sys.path.insert(0,str(here))
from local_vm import LocalState,LocalComputation,seen

def offline(event,args):
    if event.startswith('socket.'):
        raise RuntimeError("No network use in these examples")
sys.addaudithook(offline)
def sha(data): return hashlib.sha256(data).digest()
plan=(here/'expected.json').read_bytes()
if sha(plan).hex()!='900d4b29ff8321779df8dfc37c949d7a075e58bc56ba2699566e423dc7f35765':
    raise ValueError("Plan mismatch")
cfg=json.loads(plan)
artifact=json.loads((here.parent/'source/out/CheckedPayments.sol/CheckedPayments.json').read_bytes())
runtime=bytes.fromhex(artifact['deployedBytecode']['object'].removeprefix('0x'))
if sha(runtime).hex()!='5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0':
    raise ValueError("Runtime does not match the pinned local build")
abi=artifact['abi']
def types(parts): return [item['type'] for item in parts]
def prototype(item): return item['name']+'('+','.join(types(item['inputs']))+')'
funcs={item['name']:item for item in abi if item['type']=='function'}
topics={int.from_bytes(keccak(text=prototype(a)),'big'):a['name'] for a in abi if a['type']=='event'}
errors={keccak(text=prototype(a))[:4]:prototype(a) for a in abi if a['type']=='error'}
def calldata(label,*args):
    f=funcs[label]
    return keccak(text=prototype(f))[:4]+encode(types(f['inputs']),args)
def decoded(label,raw):
    return decode(types(funcs[label]['outputs']),raw)
def require(test,label):
    if not test:
        raise RuntimeError(label)

CONTRACT=bytes.fromhex('dd' * 20)
RECIPIENT=bytes.fromhex('ee' * 20)
CHAIN=31337
AMOUNT=cfg['amountInBaseUnits']
OPENING=AMOUNT*5
DEADLINE=1800000000   # Synthetic chain time
verdict=sha(b"local functional check: approved")

def local_case(name,steps):
    payer_key=keys.PrivateKey(os.urandom(32))
    payer=payer_key.public_key.to_canonical_address()
    reviewer=mldsa.MLDSA65PrivateKey.generate()
    pub=reviewer.public_key().public_bytes_raw()
    db=AtomicDB()
    def open_state(root,t,n):
        ctx=ExecutionContext(ZERO_ADDRESS,t,n,0,bytes(32),30_000_000,(),CHAIN,0,0)
        return LocalState(db,ctx,root)
    init=open_state(BLANK_ROOT_HASH,DEADLINE-121,0)
    init.set_balance(payer,OPENING)
    init.set_code(CONTRACT,runtime)
    init.persist()
    root=init.state_root
    def view(label,*args):
        data=calldata(label,*args)
        state=open_state(root,ts,idx)
        msg=Message(gas=3_000_000,to=CONTRACT,sender=payer,value=0,data=data,code=state.get_code(CONTRACT),is_static=True)
        result=LocalComputation.apply_message(state,msg,BaseTransactionContext(0,payer))
        require(not result.is_error, 'view '+label)
        return decoded(label,result.output)
    rows=[]
    pid=None
    approved=None
    paid=0
    for idx,(action,delta,want,held,received,event) in enumerate(steps,1):
        ts=DEADLINE+delta
        state=open_state(root,ts,idx)
        if action=='hold':
            data=calldata(action,RECIPIENT,sha(b'one local unit'),sha(pub),DEADLINE)
        elif action=='release':
            if approved is None:
                digest,=view('approvalDigest',pid,verdict)
                approved=calldata(action,pid,verdict,pub,reviewer.sign(digest))
            data=approved
        elif action=='refund':
            data=calldata(action,pid)
        else:
            raise ValueError(action)
        before=len(seen)
        unsigned=CancunVM.get_transaction_builder().new_unsigned_dynamic_fee_transaction(
            chain_id=CHAIN,nonce=state.get_nonce(payer),max_priority_fee_per_gas=0,
            max_fee_per_gas=0,gas=3_000_000,to=CONTRACT,
            value=AMOUNT if action=='hold' else 0,data=data,access_list=[])
        tx=unsigned.as_signed_transaction(payer_key)
        result=state.apply_transaction(tx)
        if result.is_error:
            require(isinstance(result.error,Revert), 'unexpected execution error')
            got=errors.get(result.output[:4],'unrecognized')
        else:
            got='ok'
        state.persist()
        prev=root
        root=state.state_root
        after=open_state(root,ts,idx)
        if action=='hold' and got=='ok':
            pid,=decoded(action,result.output)
        entries=result.get_log_entries()
        events=[topics.get(e[1][0],'unknown') for e in entries if e[0]==CONTRACT]
        event_ids=[e[1][1] for e in entries if e[0]==CONTRACT]
        balances=[after.get_balance(x) for x in (payer,CONTRACT,RECIPIENT)]
        observed=view('payments',pid) if pid is not None else None
        paid+=events.count('Paid')
        matching=(
            got==want and events==([event] if event else []) and
            event_ids==([pid] if event else []) and observed is not None and
            observed[4]==AMOUNT and balances==[OPENING-AMOUNT*(held+received),AMOUNT*held,AMOUNT*received]
            and paid==received and (event!='Paid' or seen[before:]==[True])
        )
        rows.append(dict(step=idx,action=action,relativeSeconds=delta,expected=want,actual=got,events=events,
                         id=pid,recordedState=observed[2] if observed else None,transactionNonce=tx.nonce,
                         localTxHash=tx.hash.hex(),callSHA256=sha(data).hex(),stateRootBefore=prev.hex(),
                         stateRootAfter=root.hex(),balances=balances,paidSoFar=paid,verified=seen[before:],ok=matching))
    return rows

report=dict(environment="Local py-evm EVM transactions, synthetic state, no RPC, zero gas price",chainId=CHAIN,
            at=int(time.time()),planSHA256=sha(plan).hex(),codeSHA256=sha(runtime).hex(),
            balancesOrder=["payer","contract","recipient"],amount=AMOUNT,
            cases={name:local_case(name,steps) for name,steps in cfg['expectations'].items()})
report['ok']=all(row['ok'] for case in report['cases'].values() for row in case)
print(json.dumps(report,indent=2))
raise SystemExit(0 if report['ok'] else 1)
