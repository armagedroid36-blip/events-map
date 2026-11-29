#!/usr/bin/env python3
"""dot-1157: сплошной перезамер ВСЕГО корпуса исторических GSC-URL (1403) на проде.

0 запросов к базе. После beta 1.44 (алиас по слагу на живую страницу + хаб по городу)
ожидание: 404 = 0. Печатает статусы, долю алиасов (canonical на другой URL),
список НЕ 200 и список алиасов в чужой домен/хаб. Контроль сенсора: главная 200,
мусорный путь 404.
"""
import sys, urllib.request, urllib.error, ssl, re, collections, concurrent.futures as cf, time

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
CANON = re.compile(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', re.I)


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=20, context=ctx) as r:
            return r.status, r.read(60000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""


# контроль сенсора
c_main, _ = fetch(BASE + "/")
c_junk, _ = fetch(BASE + "/definitely-not-a-page-1157/")
print(f"КОНТРОЛЬ: главная={c_main} (ожидание 200), мусор={c_junk} (ожидание 404)")
if c_main != 200 or c_junk != 404:
    print("КОНТРОЛЬ НЕ ПРОЙДЕН — замеру не верить")
    sys.exit(2)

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
print(f"корпус: {len(paths)} уникальных URL")

t0 = time.time()
res = collections.Counter(); dead = []; alias = 0; net = 0
with cf.ThreadPoolExecutor(max_workers=24) as ex:
    for p, (st, body) in zip(paths, ex.map(lambda x: fetch(BASE + x), paths)):
        res[st] += 1
        if st == 0:
            net += 1
        elif st != 200:
            dead.append((st, p))
        else:
            m = CANON.search(body)
            if m and m.group(1).rstrip("/") != (BASE + p).rstrip("/"):
                alias += 1
print(f"статусы: {dict(res)}  за {time.time()-t0:.0f} с; сетевых 0-статусов: {net}")
print(f"алиасов (canonical на другой URL): {alias}")
print(f"404: {res.get(404,0)}  прочих НЕ 200: {sum(v for k,v in res.items() if k not in (200,0,404))}")
if dead:
    print("НЕ 200 (все):")
    for st, p in dead:
        print(f"  {st} {p}")
sys.exit(0 if res.get(404, 0) == 0 and net <= 3 else 1)
