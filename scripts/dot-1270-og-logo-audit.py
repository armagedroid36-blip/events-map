#!/usr/bin/env python3
"""Проверка: у карточек, где og:image = logo.png, есть ли в снимке своё фото (дефект пререндера)."""
import json, os, random, re, subprocess, sys, tempfile, urllib.request

SITE = "https://mypins.site"
SAMPLE = int(os.environ.get("SAMPLE", "30"))
SEED = int(os.environ.get("SEED", "1270"))
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
TMP = os.path.join(os.environ.get("LOCALAPPDATA", tempfile.gettempdir()), "Temp")

def curl(url, timeout=30):
    out = os.path.join(TMP, "dot1270b.bin")
    p = subprocess.run(["curl", "-sS", "-L", "--max-time", str(timeout), "-A", UA, "-o", out, "-w", "%{http_code}", url],
                       capture_output=True, text=True)
    try:
        with open(out, "rb") as f:
            return int(p.stdout.strip() or 0), f.read()
    except OSError:
        return 0, b""

def get(url):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read()
    except Exception:
        return curl(url)

st, raw = get(SITE + "/data/events-full.json")
snap = json.loads(raw.decode("utf-8"))
cards = snap.get("cards") or []
print("снимок:", snap.get("generated_at"), "карточек:", len(cards))
byid = {c["id"]: c for c in cards}

_, sb = get(SITE + "/sitemap.xml")
urls = re.findall(r"<loc>([^<]+)</loc>", sb.decode("utf-8", "replace"))
ev = [u for u in urls if re.search(r"/event/[0-9a-f]{8}", u) and "/en/" not in u]
random.seed(SEED)
sample = random.sample(ev, min(SAMPLE, len(ev)))
bad = 0; logo_n = 0; checked = 0
for u in sample:
    m = re.search(r"/event/([0-9a-f]{8})", u)
    pref = m.group(1) if m else ""
    card = next((c for c in cards if c["id"].startswith(pref)), None)
    st, body = get(u)
    if st != 200:
        continue
    h = body.decode("utf-8", "replace")
    og = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']*)["\']', h, re.I)
    og = og.group(1) if og else ""
    checked += 1
    if "logo.png" in og:
        logo_n += 1
        ph = (card or {}).get("photos") or []
        if ph:
            bad += 1
            print("DEFECT: карточка с фото, а og:image = logo —", u, "| фото:", ph[:1])
print("проверено:", checked, "| og logo:", logo_n, "| Дефект (есть фото, но og=logo):", bad)
