"""Recheck the saved records with only the Python standard library."""
from pathlib import Path
import json, hashlib, re
root=Path(__file__).resolve().parents[1]
ev=root/'evidence/logs'
def check(ok, context):
    if not ok:
        raise ValueError(context)
def load(n):
    return json.loads((ev/n).read_bytes())
def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
plan=root/'runner/expected.json'
pin="17cb1b76ffc0c3954f472ace170091e99c15515d"
check(digest(plan)=="900d4b29ff8321779df8dfc37c949d7a075e58bc56ba2699566e423dc7f35765","plan hash")
cfg=json.loads(plan.read_bytes())
check(cfg['commit']==pin and pin in (ev/'environment.txt').read_text().splitlines(),'revision')
amount=cfg['amountInBaseUnits']
foundry=load('foundry.json')
ts=[(name,v['status']) for suite in foundry.values() for name,v in suite['test_results'].items()]
summary=load('foundry-summary.json')
text=(ev/'foundry.txt').read_text()
check(len(ts)==summary['passed']==summary['total']==9 and all(s=='Success' and f'[PASS] {n}' in text for n,s in ts),'Foundry')
check(len(re.findall(r'^\[PASS\]',text,re.M))==9 and '0 failed; 0 skipped' in text,'Foundry text')
check(summary['compiledRuntime']['CheckedPayments']['sha256']=='5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0','runtime')
checks=[]
roots=[]
for n in ['01','02']:
    a=load(f'local-crypto-{n}.json')
    check(a['simulatorSHA256']=='db8b5cdbf074f563ca78e8e1fce6781fb6df30beba163ffa0e44b2c0b6a898fe','simulator')
    check(a['network'] is False and a['sourceExit']==0 and a['blockNumber'] is None and a['chainIdForSimulation']==196,'scope')
    check(a['passed']==a['total']==len(a['checks'])==15 and all(s.startswith('ok ') for s in a['checks']),'15 checks')
    check(len(a['calls'])==18 and a['verifierCalls']==10 and a['validVerifications']==2 and a['rejectedVerifications']==8,'verifier calls')
    check(sum(len(c['verifications']) for c in a['calls'])==10 and sum(sum(c['verifications']) for c in a['calls'])==2,'signature results')
    checks.append(a['checks'])
    b=load(f'lifecycle-{n}.json')
    check(b['ok'] and b['chainId']==31337 and b['planSHA256']==digest(plan) and b['amount']==amount,'lifecycle metadata')
    check(b['codeSHA256']==summary['compiledRuntime']['CheckedPayments']['sha256'],'lifecycle bytecode')
    check(set(b['cases'])==set(cfg['expectations']),'cases')
    for case,expected in cfg['expectations'].items():
        rows=b['cases'][case]
        check(len(rows)==len(expected),case)
        check(len({r['localTxHash'] for r in rows})==len(rows) and len({r['id'] for r in rows})==1,'distinct local transactions for one item')
        for i,(row,(action,t,result,h,r,e)) in enumerate(zip(rows,expected)):
            check(row['ok'] and row['action']==action and row['relativeSeconds']==t and row['actual']==result and row['step']==i+1,case)
            check(row['transactionNonce']==i and (not i or row['stateRootBefore']==rows[i-1]['stateRootAfter']),'state continuity')
            check(row['events']==([e] if e else []) and row['paidSoFar']==r,'event count')
            check(row['balances']==[(5-h-r)*amount,h*amount,r*amount],'ledger')
            if e=='Paid': check(row['verified']==[True],'accepted approval')
    x,y=b['cases']['normal_retry'][1:]
    check(x['callSHA256']==y['callSHA256'] and x['recordedState']==y['recordedState'] and x['balances']==y['balances'],'retry')
    roots.append(x['localTxHash'])
check(checks[0]==checks[1] and roots[0]!=roots[1],'two distinct runs')
print("Checked both records. Foundry 9/9. Local cryptographic simulation 15/15. Three local lifecycles, eight state transitions per run.")
print("Repeated payout request: identical payload, distinct transaction, one Paid event, unchanged balances.")
print("Expiry: release accepted at T. Refund rejected at T and accepted at T+1.")
