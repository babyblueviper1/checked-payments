"""Offline cross-check of the 15 X Layer results and the original local records.
Uses only the standard library. Reads an included sanitized record, no RPC.
"""
from pathlib import Path
import hashlib, json, re, subprocess, sys
from collections import Counter

root = Path(__file__).resolve().parent
def check(ok, reason):
    if not ok:
        raise ValueError(reason)
def load(name):
    return json.loads((root/name).read_bytes())
def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

manifest = root/'SHA256SUMS'
if manifest.is_file():
    entries = manifest.read_text(encoding='utf-8').splitlines()
    for entry in entries:
        expected, name = entry.split('  ',1)
        member = (root/name).resolve()
        check(member.is_relative_to(root) and digest(member)==expected, name)
    print("Manifest verified:", len(entries), "files.")
subprocess.run([sys.executable, '-I','-B','-S',str(root/'runner/verify.py')],check=True)
meta = load('trace-01/run.json')
signatures = load('selectors.json')
labels = {v:k for k,v in signatures.items()}
lines = (root/'trace-01/stdout.txt').read_text(encoding='utf-8').splitlines()
rows = [json.loads(line) for line in (root/'trace-01/rpc.ndjson').read_bytes().splitlines()]
heads = load('block-readback.json')
check(meta['endpoint']==heads['endpoint']=='https://rpc.xlayer.tech' and meta['chainId']==heads['chainId']==196,'network')
check(meta['commit']=='17cb1b76ffc0c3954f472ace170091e99c15515d' and meta['tree']=='84ab5ef7061b63b63ed50e98e4a11cb154439c15','revision')
check(meta['simulatorExit']==0 and 'failureClass' not in meta,'execution')
build=load('evidence/logs/foundry-summary.json')['compiledRuntime']
check(meta['runtimeSHA256']=={k:v['sha256'] for k,v in build.items()},'runtime hashes')
check(len(lines)==16 and all(x.startswith('ok ') for x in lines[:15]),'simulator results')
for n in ['01','02']:
    prior=load(f'evidence/logs/local-crypto-{n}.json')
    check(meta['simulatorSHA256']==prior['simulatorSHA256'],'same simulator')
    check(lines[:15]==prior['checks'],'all 15 rows agree with local run '+n)
expected_methods=['eth_chainId','eth_getBlockByNumber']+18*['eth_call']+['eth_blockNumber','eth_getBlockByNumber']
check([r['method'] for r in rows]==expected_methods and meta['methods']==dict(Counter(expected_methods)),'RPC sequence')
for i,row in enumerate(rows):
    check(row['index']==i+1 and row['httpStatus']==200,'HTTP response')
    check(meta['startUTC']<=row['startUTC']<=row['endUTC']<=meta['endUTC'],'times')
    check(not i or rows[i-1]['endUTC']<=row['startUTC'],'order')
    for key in ['requestSHA256','responseSHA256']:
        check(re.fullmatch('[0-9a-f]{64}',row[key]),key)
check(int(rows[0]['resultHex'],16)==196,'eth_chainId')
check(heads['checks']==[meta['opening'],meta['closing']],'later block readback')
for r,h in zip([rows[1],rows[-1]],heads['checks']):
    check((r['number'],r['blockHash'],r['blockUnixTime'])==(h['number'],h['hash'],h['timestamp']),'header identity')
closing=int(rows[-2]['resultHex'],16)
check(rows[1]['blockTag']=='latest' and rows[-1]['blockTag']==hex(closing),'header tags')
check(closing==meta['closing']['number']>=meta['opening']['number'],'observed heights')
check(lines[-1]==f'15 of 15 pass, X Layer block {closing}','simulator banner')
calls=rows[2:-2]
check(all(r['blockTag']=='latest' and re.fullmatch('[0-9a-f]{64}',r['calldataSHA256']) for r in calls),'call tag or input hash format')
reads=[r for r in calls if labels[r['functionSelector']].startswith('digest(')]
cases=[r for r in calls if labels[r['functionSelector']].startswith('run(')]
check([r['index'] for r in reads]==[3,6,8] and len(cases)==15,'driver sequence')
check(len({r['resultHex'] for r in reads})==1 and all(len(r['resultHex'])==66 for r in reads),'three digest values')
outcomes=[]
for i,r in enumerate(cases):
    if i==0:
        raw=bytes.fromhex(r['resultHex'][2:])
        paid,gas=int.from_bytes(raw[:32],'big'),int.from_bytes(raw[32:],'big')
        check(len(raw)==64 and paid==10**15,'first payment')
        observed=str((paid,gas))
    else:
        check(r['errorCode']==3 and 'resultHex' not in r,'expected revert')
        observed=labels[r['errorSelector']]
    check(lines[i].rsplit(' -> ',1)[-1]==observed,f'RPC versus stdout at case {i+1}')
    outcomes.append(observed)
check(Counter(outcomes[1:])==Counter({'BadSignature()':10,'WrongReviewer()':1,'NotHeld()':1,'TooEarly()':1,'BadInput()':1}),'return counts')
check(outcomes[10]=='NotHeld()','duplicate approval in simulator')
fixture=load('evidence/logs/abi-example.json')
check(fixture['match'] and fixture['abiLength']==352 and fixture['pythonKeccak']==fixture['solidityDigest']=='0x75159b874cb24607d0798a54caf9dc002a18c76f296041c8771779d571e4a882','encoding fixture')
print('15/15 X Layer outcome rows match both local records. 18 eth_call requests, three digest reads, one successful payment and 14 expected reverts.')
print('Observed block heights',meta['opening']['number'],'and',closing,'on chain',meta['chainId'])
print('The offline verification checks record consistency. The RPC observations are unsigned.')
