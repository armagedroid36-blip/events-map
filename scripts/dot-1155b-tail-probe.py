#!/usr/bin/env python3
"""dot-1155b: остаток исторических GSC-URL БЕЗ направления в слаге — сколько живых.

0 запросов к базе. Сэмпл 80 (seed 1155) из адресов, у которых слаг не содержит
направления из ORPHAN_HUB_KEYS. Интерес: сколько из них 404 (класс 1154 их не лечит).
"""
import sys, random, urllib.request, urllib.error, ssl, re, collections, concurrent.futures as cf

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
HUB_KEYS = ['nha-trang', 'nhatrang', 'da-nang', 'danang', 'koh-samui',
            'ayia-napa', 'agia-napa', 'ayianapa', 'protaras', 'paralimni', 'famagusta',
            'larnaca', 'limassol', 'nicosia', 'paphos', 'pafos', 'cyprus',
            'seminyak', 'canggu', 'changgu', 'ubud', 'sanur', 'jimbaran', 'pecatu',
            'uluwatu', 'kuta', 'denpasar', 'amed', 'lovina', 'bali']


def hub(slug):
    s = f"-{slug.lower()}-"
    for k in HUB_KEYS:
        if f"-{k}-" in s:
            return k
    return ''


def status(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=25, context=ctx) as r:
            return r.status, r.read(120000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""


paths = []
with open("scripts/data/gsc-404-urls.txt", encoding="utf-8") as f:
    for line in f:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        p = line.replace(BASE, "").split("#")[0].split("?")[0]
        if p.startswith("/"):
            paths.append(p)
paths = sorted(set(paths))
tail = []
for p in paths:
    seg = [s for s in p.strip("/").split("/") if s]
    slug = seg[-1] if seg else ''
    if not hub(slug):
        tail.append(p)
print(f"всего URL: {len(paths)}, хвост без направления: {len(tail)}")

rnd = random.Random(1155)
N = int(sys.argv[1]) if len(sys.argv) > 1 else 80
sample = rnd.sample(tail, min(N, len(tail)))
res = collections.Counter(); dead = []
with cf.ThreadPoolExecutor(max_workers=12) as ex:
    for p, (st, body) in zip(sample, ex.map(lambda x: status(BASE + x), sample)):
        res[st] += 1
        if st != 200:
            dead.append((st, p))
print("статусы хвоста:", dict(res))
print(f"доля 404 в хвосте: {res.get(404,0)}/{len(sample)}")
if dead:
    print("НЕ 200 (первые 20):")
    for st, p in dead[:20]:
        print(f"  {st} {p}")
