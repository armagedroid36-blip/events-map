#!/usr/bin/env python3
"""dot-1153: живые ли исторические URL из выгрузки GSC (scripts/data/gsc-404-urls.txt).

0 запросов к базе. Сэмпл детерминированный (seed), статус — GET без фрагмента,
браузерный UA. Классы: 200 (страница жива, алиас/канон), 301/308 (редирект),
404 (потерян), прочее. Контроль: заведомо живой /, заведомо мёртвый путь.
"""
import random, urllib.request, urllib.error, ssl, sys, re, collections, concurrent.futures as cf

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
SAMPLE = int((sys.argv[1] if len(sys.argv) > 1 else "60"))
SEED = 1153


def status(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=25, context=ctx) as r:
            body = r.read(200000).decode("utf-8", "replace")
            return r.status, r.geturl(), body
    except urllib.error.HTTPError as e:
        return e.code, url, ""
    except Exception as e:
        return 0, url, str(e)[:60]


paths = []
with open("scripts/data/gsc-404-urls.txt", encoding="utf-8") as f:
    for line in f:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        p = line.replace(BASE, "").split("#")[0]
        if p.startswith("/"):
            paths.append(p)
paths = sorted(set(paths))
print(f"исторических URL в файле: {len(paths)}, сэмпл {SAMPLE} (seed {SEED})")

# контроль сенсора
c_live = status(BASE + "/")[0]
c_dead = status(BASE + "/definitely-not-a-page-1153/")[0]
print(f"контроль: главная={c_live} (ожидание 200), мусорный путь={c_dead} (ожидание 404)")
if c_live != 200 or c_dead != 404:
    print("КОНТРОЛЬ НЕ ПРОШЁЛ — результат недействителен")
    sys.exit(1)

rnd = random.Random(SEED)
sample = rnd.sample(paths, min(SAMPLE, len(paths)))
res = collections.Counter()
bad = []
alias_like = 0
with cf.ThreadPoolExecutor(max_workers=12) as ex:
    for p, (st, final, body) in zip(sample, ex.map(lambda x: status(BASE + x), sample)):
        res[st] += 1
        if st != 200:
            bad.append((st, p))
        else:
            # страница-алиас: canonical ведёт на другой URL
            m = re.search(r'rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', body)
            if m and m.group(1).rstrip("/") != BASE + p.rstrip("/"):
                alias_like += 1
print("статусы:", dict(res))
print(f"200 с canonical на другой URL (алиас): {alias_like} из {res.get(200,0)}")
if bad:
    print("НЕ 200 (первые 15):")
    for st, p in bad[:15]:
        print(f"  {st} {p}")
print(f"ИТОГО: проверено {len(sample)}, живых 200: {res.get(200,0)}, "
      f"редиректов: {res.get(301,0)+res.get(308,0)}, 404: {res.get(404,0)}, сетевых: {res.get(0,0)}")
