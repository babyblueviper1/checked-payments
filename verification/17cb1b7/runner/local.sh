#!/usr/bin/env bash
set -euo pipefail
umask 077
WORK=$(cd "$(dirname "$0")/.." && pwd)
DIR="$WORK/evidence/logs"
PIN=17cb1b76ffc0c3954f472ace170091e99c15515d
TREE=84ab5ef7061b63b63ed50e98e4a11cb154439c15
cd "$WORK/source"
export PATH="$HOME/.foundry/bin:$HOME/.local/bin:/usr/bin:/bin"
export LC_ALL=C.UTF-8 NO_COLOR=1
SOLC="$HOME/.local/share/svm/0.8.34/solc-0.8.34"
test "$(git rev-parse HEAD)" = "$PIN"
test "$(git rev-parse 'HEAD^{tree}')" = "$TREE"
git -c core.filemode=false diff --exit-code HEAD --quiet -- .
mkdir -p "$DIR"
test ! -e "$DIR/foundry.txt"
git ls-files -z | xargs -0 sha256sum > "$DIR/tracked.sha256"
{
  date -u +%FT%TZ
  uname -srm
  git version
  git rev-parse HEAD 'HEAD^{tree}'
  forge --version
  cast --version
  "$SOLC" --version
  python3 --version
  sha256sum "$(command -v forge)" "$(command -v cast)" "$SOLC" | sed -E 's@  .*/@  @'
} > "$DIR/environment.txt"
cat "$DIR/environment.txt"
forge test --offline --use "$SOLC" 2>&1 | tee "$DIR/foundry.txt"
forge build --offline --use "$SOLC" > "$DIR/build.txt" 2>&1
forge test --offline --use "$SOLC" --json > "$DIR/foundry.json" 2> "$DIR/foundry-stderr.txt"
python3 -I -S -B - "$DIR" <<'PY'
import hashlib, json, pathlib,sys
directory=pathlib.Path(sys.argv[1])
j=json.loads((directory/'foundry.json').read_bytes())
out={}
for name,tests in j.items():
    out[name]={k:dict(status=v["status"],reason=v.get("reason")) for k,v in tests["test_results"].items()}
bytecodes={}
for name in ['CheckedPayments','Driver']:
    f=pathlib.Path(f'out/{name}.sol/{name}.json')
    a=json.loads(f.read_bytes())
    b=bytes.fromhex(a['deployedBytecode']['object'].removeprefix("0x"))
    bytecodes[name]={'length':len(b),'sha256':hashlib.sha256(b).hexdigest()}
n=sum(len(v) for v in out.values())
passed=sum(1 for d in out.values() for v in d.values() if v['status']=='Success')
(directory/'foundry-summary.json').write_text(json.dumps(dict(passed=passed,total=n,tests=out,compiledRuntime=bytecodes),sort_keys=True,indent=2)+'\n')
print('Second pass', passed,'of',n,bytecodes)
if not n==passed==9: raise SystemExit(1)
PY
sha256sum --check "$DIR/tracked.sha256"
git -c core.filemode=false diff --exit-code HEAD --quiet -- .
date -u +%FT%TZ
