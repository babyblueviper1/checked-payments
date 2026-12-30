#!/usr/bin/env bash
# Run only with a local checkout and a Python environment you control.
set -euo pipefail
umask 077
export PATH="$HOME/.foundry/bin:/usr/bin:/bin" LC_ALL=C.UTF-8
export GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0
if [[ $# -ne 2 || ! -d "$1/.git" || ! -x "$2" ]]; then
  echo "Usage: bash runner/reproduce.sh /path/to/private-repo /path/to/venv/bin/python" >&2
  exit 2
fi
DIR=$(cd "$(dirname "$0")/.." && pwd)
LOCAL=$(cd "$1" && pwd)
PY="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
PIN=17cb1b76ffc0c3954f472ace170091e99c15515d
if [[ -f "$DIR/SHA256SUMS" ]]; then
  (cd "$DIR" && sha256sum --check --strict SHA256SUMS)
fi
WORK=$(mktemp -d "$DIR/fresh.XXXXXXXX")
echo "New run in $WORK"
cp -R "$DIR/runner" "$WORK/runner"
git -c core.hooksPath=/dev/null clone --quiet --local --no-hardlinks --no-checkout -- "$LOCAL" "$WORK/source"
git -C "$WORK/source" -c core.hooksPath=/dev/null -c core.autocrlf=false checkout --quiet --detach "$PIN"
(cd "$WORK/source" && sha256sum --check --strict "$DIR/evidence/logs/tracked.sha256")
cd "$WORK"
bash runner/local.sh
EV="$WORK/evidence/logs"
"$PY" -I -B runner/vector.py > "$EV/abi-example.json"
cmp "$DIR/evidence/logs/abi-example.json" "$EV/abi-example.json"
echo "ABI fixture matches the recorded digest."
for N in 01 02; do
  "$PY" -I -B runner/offline.py > "$EV/local-crypto-$N.json"
  "$PY" -I -B runner/lifecycle.py > "$EV/lifecycle-$N.json"
done
python3 -I -B -S runner/verify.py
echo "All local checks completed in $WORK"
