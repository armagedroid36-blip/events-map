#!/usr/bin/env python3
"""dot-1155: приёмка ремонта 1154 на ВСЁМ распознанном корпусе исторических GSC-URL.

0 запросов к базе. Из scripts/data/gsc-404-urls.txt берутся адреса, у которых слаг
содержит направление из ORPHAN_HUB_KEYS (та же таблица, что в seo-prerender.mjs),
и проверяются ВСЕ. Классы: 200-канон, 200-алиас (canonical ведёт на другой URL),
301/308, 404, сетевые. Контроль сенсора: живой / = 200, мусорный путь = 404.
"""
import urllib.request, urllib.error, ssl, re, collections, concurrent.futures as cf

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
            return r.status, r.read(200000).decode("utf-8", "replace")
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
print(f"исторических URL в файле: {len(paths)}")

c_live = status(BASE + "/")[0]
c_dead = status(BASE + "/definitely-not-a-page-1155/")[0]
print(f"контроль: главная={c_live} (ожидание 200), мусор={c_dead} (ожидание 404)")
if c_live != 200 or c_dead != 404:
    print("КОНТРОЛЬ НЕ ПРОШЁЛ — результат недействителен")
    raise SystemExit(1)

targets = []
for p in paths:
    seg = [s for s in p.strip("/").split("/") if s]
    slug = seg[-1] if seg else ''
    h = hub(slug)
    if h:
        targets.append((p, h))
print(f"распознанных по направлению (ORPHAN_HUB_KEYS): {len(targets)}")

res = collections.Counter(); hubres = collections.Counter()
alias_hub = collections.Counter(); bad = []
with cf.ThreadPoolExecutor(max_workers=12) as ex:
    for (p, h), (st, body) in zip(targets, ex.map(lambda t: status(BASE + t[0]), targets)):
        res[st] += 1
        if st != 200:
            bad.append((st, p, h))
            hubres[(h, st)] += 1
        else:
            m = re.search(r'rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', body)
            canon = m.group(1).rstrip("/") if m else ""
            if canon and canon != (BASE + p.rstrip("/")):
                alias_hub[canon.replace(BASE, '') or "/"] += 1
print("статусы:", dict(res))
print("canonical алиасов по хабам:", dict(alias_hub.most_common(10)))
if bad:
    print("НЕ 200 (все):")
    for st, p, h in bad[:40]:
        print(f"  {st} [{h}] {p}")
print(f"ИТОГО: проверено {len(targets)}, 200: {res.get(200,0)}, "
      f"301/308: {res.get(301,0)+res.get(308,0)}, 404: {res.get(404,0)}, сетевых: {res.get(0,0)}")
