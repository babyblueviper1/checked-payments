import re
def seconds(text):                                               # looks right, but takes the units in any order
    parts = re.findall(r"(\d+)([dhms])", text)
    if not parts or "".join(a + b for a, b in parts) != text: raise ValueError(text)
    return sum(int(a) * {"d": 86400, "h": 3600, "m": 60, "s": 1}[b] for a, b in parts)
