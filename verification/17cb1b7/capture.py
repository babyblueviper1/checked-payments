"""Run the upstream simulator unchanged with a read-only, hash-logging HTTPS opener.
Only test/simulate.py supplies eth_call bodies. Real RPC data passes through unchanged.
Invoke with a private repository path and an empty output directory.
"""
from pathlib import Path
import contextlib, datetime, hashlib, io, json, os, re, runpy, sys, time, urllib.request, subprocess
import cryptography
from cryptography.hazmat.backends.openssl.backend import backend
now=lambda:datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
sha=lambda b:hashlib.sha256(b).hexdigest()
def require(ok,err):
    if not ok:
        raise RuntimeError(err)
src=Path(sys.argv[1]).resolve()
dest=Path(sys.argv[2]).resolve()
require(dest.is_dir() and not list(dest.iterdir()),'output dir must be empty')
pin='17cb1b76ffc0c3954f472ace170091e99c15515d'
tree='84ab5ef7061b63b63ed50e98e4a11cb154439c15'
def git(*args):
    return subprocess.check_output(['git','-c','core.filemode=false','-C',str(src),*args],text=True).strip()
require(git('rev-parse','HEAD')==pin and git('rev-parse','HEAD^{tree}')==tree,'commit/tree')
require(git('status','--porcelain')=='','status')
script=src/'test/simulate.py'
script_sha=sha(script.read_bytes())
require(script_sha=='db8b5cdbf074f563ca78e8e1fce6781fb6df30beba163ffa0e44b2c0b6a898fe','simulator')
runtime={
    'CheckedPayments':'5e602d6efc6a8b3e34d09c460e33b061ccef38d3773e32ffa923265ec829c2a0',
    'Driver':'88c39367bff8f8f652cc92e54d70525432a10b6f8939f6954796c60f42bf1a7e'
}
for n,expected in runtime.items():
    artifact=json.loads((src/'out'/(n+'.sol')/(n+'.json')).read_bytes())
    require(sha(bytes.fromhex(artifact['deployedBytecode']['object'][2:]))==expected,'runtime')
rpc='https://rpc.xlayer.tech'
os.environ['XLAYER_RPC']=rpc
os.environ['CAST']=str(Path.home()/'.foundry/bin/cast')
V='0x'+'0'*36+'c0de'
D='0x'+'0'*36+'d41e'
meta=dict(startUTC=now(),commit=pin,tree=tree,simulatorSHA256=script_sha,runtimeSHA256=runtime,endpoint=rpc,
          state='latest with two code overrides and a synthetic driver balance',
          python=sys.version.split()[0],cryptography=cryptography.__version__,backend=backend.openssl_version_text(),
          cast=subprocess.check_output([os.environ['CAST'],'--version'],text=True).splitlines()[0],
          network='X Layer mainnet',calls=[])
class DenyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise RuntimeError('no redirects')
def append_row(row):
    with (dest/'rpc.ndjson').open('a',encoding='utf8',newline='\n') as f:
        f.write(json.dumps(row,separators=(',',':'))+'\n')
class Recorder(urllib.request.BaseHandler):
    handler_order=450
    def https_request(self,req):
        require(req.get_method()=='POST' and req.full_url==rpc,'endpoint or method')
        x=json.loads(req.data)
        m=x['method']
        p=x['params']
        require(x['jsonrpc']=='2.0' and x['id']==1,'version or id')
        row=dict(index=len(meta['calls'])+1,method=m,startUTC=now(),requestSHA256=sha(req.data))
        if m=='eth_call':
            tx,tag,overrides=p
            require(meta.get('chainId')==196 and tag=='latest' and set(overrides)=={V,D},'network or overrides')
            require(set(tx)=={'to','gas','data'} and tx['to']==D and tx['gas']=='0x2dc6c0','tx shape')
            require(set(overrides[V])=={'code'} and set(overrides[D])=={'code','balance'} and int(overrides[D]['balance'],16)==10**18,'state shape')
            for a,n in ((V,'CheckedPayments'),(D,'Driver')):
                require(sha(bytes.fromhex(overrides[a]['code'][2:]))==runtime[n],'transmitted runtime differs')
            payload=bytes.fromhex(tx['data'][2:])
            row.update(blockTag=tag,calldataBytes=len(payload),calldataSHA256=sha(payload),functionSelector=tx['data'][:10])
        elif m=='eth_getBlockByNumber':
            require(len(p)==2 and p[1] is False and (p[0]=='latest' or re.fullmatch('0x[0-9a-f]+',p[0])),'read block')
            row['blockTag']=p[0]
        else:
            require(m in ('eth_chainId','eth_blockNumber') and p==[],'unsupported RPC method')
        req.record=row
        meta['calls'].append(row)
        return req
    def https_response(self,req,res):
        row=req.record
        require(res.status==200,'HTTP status '+str(res.status))
        data=res.read(1500000)
        res.close()
        x=json.loads(data)
        require(x.get('jsonrpc')=='2.0' and x.get('id')==1,'bad response')
        row.update(endUTC=now(),httpStatus=res.status,responseSHA256=sha(data))
        if 'error' in x:
            e=x['error']
            ed=e.get('data') or ''
            row.update(errorCode=e.get('code'),errorSelector=ed[:10] if isinstance(ed,str) and re.fullmatch('0x[0-9a-fA-F]{8,}',ed) else None)
        elif row['method']=='eth_getBlockByNumber':
            h=x['result']
            row.update(number=int(h['number'],16),blockHash=h['hash'],blockUnixTime=int(h['timestamp'],16))
        else:
            r=x['result']
            require(re.fullmatch('0x[0-9a-fA-F]{1,128}',r),'unexpected response length')
            row['resultHex']=r
        append_row(row)
        # Hand the unchanged network response bytes back to json.load.
        from urllib.response import addinfourl
        original=addinfourl(io.BytesIO(data),res.headers,req.full_url,res.status)
        original.msg=res.msg
        return original
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({}),DenyRedirect,Recorder()))
def read(m,p):
    q=json.dumps(dict(jsonrpc='2.0',id=1,method=m,params=p)).encode()
    with urllib.request.urlopen(urllib.request.Request(rpc,q,{'content-type':'application/json','user-agent':'curl/8'}),timeout=20) as r:
        return json.load(r)['result']
def head(tag):
    h=read('eth_getBlockByNumber',[tag,False])
    return dict(number=int(h['number'],16),hash=h['hash'],timestamp=int(h['timestamp'],16))
def write(name,data):
    with (dest/name).open('x',encoding='utf-8',newline='\n') as f:
        f.write(data.rstrip()+'\n')
stream=io.StringIO()
try:
    meta['chainId']=int(read('eth_chainId',[]),16)
    require(meta['chainId']==196,'chain id')
    meta['opening']=head('latest')
    require(abs(time.time()-meta['opening']['timestamp'])<120,'clock or stale network head')
    print('Connected',meta['chainId'],meta['opening'],flush=True)
    meta['simulatorStartUTC']=now()
    try:
        with contextlib.redirect_stdout(stream):
            runpy.run_path(str(script),run_name='__main__')
    except SystemExit as e:
        meta['simulatorExit']=int(e.code)
    meta['simulatorEndUTC']=now()
    last=meta['calls'][-1]
    require(last['method']=='eth_blockNumber' and 'resultHex' in last,'closing block')
    meta['closing']=head(last['resultHex'])
    require(meta['closing']['number']==int(last['resultHex'],16),'closing block mismatch')
    require(meta['closing']['number']>=meta['opening']['number'],'nonmonotonic block observation')
    require(meta.get('simulatorExit')==0,'upstream suite exit')
except Exception as e:
    meta['failureClass']=type(e).__name__
    print('Run stopped',type(e).__name__,'after',len(meta['calls']),'requests',flush=True)
    raise
finally:
    meta['endUTC']=now()
    output=stream.getvalue()
    if output:
        write('stdout.txt',output)
        print(output,end='')
    meta['methods']={m:sum(c['method']==m for c in meta['calls']) for m in sorted({c['method'] for c in meta['calls']})}
    del meta['calls']
    write('run.json',json.dumps(meta,indent=2))
    print(meta.get('closing'),meta['methods'],meta['endUTC'],flush=True)
