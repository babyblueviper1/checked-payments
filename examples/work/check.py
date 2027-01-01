"""Check for one order: a Python file with seconds(text) that turns "1h30m", "45s" or "2d" into seconds and raises ValueError for anything else.
Exit 0: passes. Exit 10: does not. The delivered code runs in a process of its own and only its answers are read."""
import json, subprocess, sys
CASES = [("45s", 45), ("2m", 120), ("1h30m", 5400), ("2d", 172800), ("1d2h3m4s", 93784), ("0s", 0), ("", None), ("10", None), ("5x", None), ("-3s", None), ("1m1h", None), ("1h 30m", None)]
ASK = """
import importlib.util, json, sys
s = importlib.util.spec_from_loader("work", loader=None); m = importlib.util.module_from_spec(s); exec(compile(open(sys.argv[1]).read(), "work", "exec"), m.__dict__)
try: a = m.seconds(json.loads(sys.argv[2]))
except ValueError: a = None
print(json.dumps([sys.argv[3], a]))
"""
import secrets
for text, want in CASES:
    tag = secrets.token_hex(16)                                  # an answer must carry this case's tag
    try: p = subprocess.run([sys.executable, "-I", "-c", ASK, sys.argv[1], json.dumps(text), tag], capture_output=True, text=True, timeout=4)
    except subprocess.TimeoutExpired: sys.exit(10)
    try: got = json.loads(p.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): sys.exit(10)
    if p.returncode != 0 or got != [tag, want] or isinstance(got[1], bool): sys.exit(10)
sys.exit(0)
