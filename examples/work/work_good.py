import re
def seconds(text):
    m = re.fullmatch(r"(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?", text)
    if not text or not m: raise ValueError(text)
    return sum(int(v or 0) * k for v, k in zip(m.groups(), (86400, 3600, 60, 1)))
