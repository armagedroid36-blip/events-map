#!/usr/bin/env python3
"""dot-1163b: содержит ли meta description EN-страницы НАЗВАНИЕ события.

0 запросов к базе: снимок + archive.json + HTML. Класс: шаблонное описание
источника («Venue: … Address: … Start: …») без названия — плохо для выдачи
и даёт одинаковые описания разным событиям.
"""
import json, os, random, re, sys, time, urllib.request, urllib.error, html, difflib
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")


def get(url, tries=3):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception:
            time.sleep(1.5)
    return 0, ""


def norm(s):
    return re.sub(r"\s+", " ", html.unescape(s or "")).strip()


def meta(page):
    p = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']*)["\']', page, re.I)
    if not p:
        p = re.search(r'<meta[^>]+content=["\']([^"\']*)["\'][^>]+name=["\']description["\']', page, re.I)
    return norm(p.group(1)) if p else ""


st, snap = get(f"{BASE}/data/events.json?v={int(time.time())}")
cards = json.loads(snap).get("cards") or []
byid = {c.get("id"): c for c in cards if c.get("id")}
arch = {}
st, aj = get(f"{BASE}/data/archive.json")
if st == 200 and aj:
    arch = {c["id"]: c for c in json.loads(aj).get("events") or [] if c.get("id")}
print(f"снимок {len(cards)}, архив {len(arch)}")

st, sm = get(f"{BASE}/sitemap.xml")
en = [u for u in re.findall(r"<loc>([^<]+)</loc>", sm) if "/en/event/" in u]
random.seed(1163)
sample = random.sample(en, min(int(os.environ.get("SAMPLE", "180")), len(en)))


def one(u):
    st, page = get(u)
    if st != 200:
        return None
    cid = re.search(r"/en/event/([0-9a-f-]{36})/", u).group(1)
    card = byid.get(cid) or arch.get(cid)
    return u, meta(page), card


rows = []
with ThreadPoolExecutor(max_workers=24) as ex:
    for r in ex.map(one, sample):
        if r:
            rows.append(r)

named = 0
noname = []
tpl = 0
for u, desc, card in rows:
    if not card:
        continue
    ten = norm(card.get("title_en") or card.get("title") or "")
    key = ten.lower()[:25]
    has = key and key in desc.lower()
    if not has and len(ten) > 6:
        ratio = difflib.SequenceMatcher(None, ten.lower(), desc.lower()).ratio()
        has = ratio > 0.25
    if has:
        named += 1
    else:
        noname.append((u, ten, desc))
    if re.match(r"^[A-Za-z ,']+\d{4}\.?\s*(Venue|Место):", desc) or "Address:" in desc:
        tpl += 1

print(f"проверено {len(rows)}; с названием в описании: {named}; без названия: {len(noname)}")
print(f"шаблонных («Venue: … Address: …»): {tpl}")
for u, ten, desc in noname[:10]:
    print(f"  {ten[:50]} | {desc[:120]}")
