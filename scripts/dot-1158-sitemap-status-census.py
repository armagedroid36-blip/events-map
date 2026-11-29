import re, os, sys, time, json
import urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

d = os.path.dirname(os.path.abspath(__file__))
sm = open(os.path.join(d, "sm.xml"), encoding="utf-8", errors="ignore").read()
locs = re.findall(r"<loc>([^<]+)</loc>", sm)
HOST = "https://mypins.site/"
paths = [u[len(HOST):] if u.startswith(HOST) else u for u in locs]
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml"}

def head(p):
    url = HOST + p
    for meth in ("HEAD", "GET"):
        try:
            req = urllib.request.Request(url, method=meth, headers=UA)
            with urllib.request.urlopen(req, timeout=12) as r:
                return p, r.status, len(r.read(2000)) if meth == "GET" else 0
        except urllib.error.HTTPError as e:
            return p, e.code, 0
        except Exception as e:
            if meth == "GET":
                return p, 0, str(e)[:40]
    return p, 0, "?"

t0 = time.time()
res = {}
lock = Lock()
BUDGET = 150
def run(p):
    if time.time() - t0 > BUDGET:
        return
    r = head(p)
    with lock:
        res[r[0]] = r[1]

with ThreadPoolExecutor(max_workers=24) as ex:
    list(ex.map(run, paths))

from collections import Counter
c = Counter(res.values())
print("checked:", len(res), "of", len(paths), "in", round(time.time()-t0,1), "s")
print("statuses:", dict(c))
bad = [p for p, s in res.items() if s != 200]
print("NOT 200:", len(bad))
for p in bad[:20]:
    print("  ", res[p], p)
