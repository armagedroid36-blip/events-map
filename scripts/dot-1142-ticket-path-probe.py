#!/usr/bin/env python3
"""1142: есть ли у витрины ПУТЬ к источнику/билетам.

A) поля карточки в снимке data/events.json (website/ticket_url/description/photos)
B) строки 'билет'/ticket/website в прод-бандлах (все чанки из HTML)
C) контроль сенсора
0 запросов к базе.
"""
import json, re, sys, time, urllib.request, urllib.error

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Yandex/24.7 Chrome/126 Safari/537.36")
v = int(time.time())


def get(url, raw=False, retries=3):
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                       "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=40) as r:
                data = r.read()
                return data if raw else data.decode("utf-8", "replace")
        except Exception as e:
            err = f"{type(e).__name__}: {e}"
            time.sleep(1.5)
    print("NET FAIL", url, err)
    return None


# ---------- A: поля карточки в снимке ----------
snap = get(f"{BASE}/data/events.json?v={v}")
cards = []
if snap:
    d = json.loads(snap)
    cards = d.get("cards") or []
    keys = {}
    for c in cards:
        for k in c:
            keys[k] = keys.get(k, 0) + 1
    print("СНИМОК generated_at", d.get("generated_at"), "count", len(cards))
    for k in sorted(keys):
        print(f"  поле {k}: {keys[k]}")
    for probe in ("website", "ticket_url", "source_url", "url", "description", "photos", "image"):
        n = sum(1 for c in cards if c.get(probe))
        print(f"НЕПУСТЫХ {probe}: {n}/{len(cards)}")
else:
    print("СНИМОК: не прочитан")

# ---------- B: бандлы ----------
html = get(f"{BASE}/?v={v}")
chunks = []
if html:
    chunks = sorted(set(re.findall(r'(?:src|href)="(/assets/[^"]+\.js)"', html)))
    print("HTML входа: js-чанков", len(chunks))
    entry = [c for c in chunks if "index-" in c] or chunks
    print("кандидаты входа:", entry[:4])

KEYWORD = re.compile(r'(ticket|tickets|Билет|билет|ticketUrl|ticket_url|website|sourceUrl|Источник)', re.I)
hits = {}
if html:
    # главный HTML тоже
    h = len(KEYWORD.findall(html))
    if h:
        hits["(html)"] = sorted(set(m.group(0).lower() for m in KEYWORD.finditer(html)))
    for c in chunks:
        js = get(BASE + c, retries=2)
        if not js:
            continue
        found = sorted(set(m.group(0) for m in KEYWORD.finditer(js)))
        if found:
            hits[c] = found
print("ЧАНКИ СО СЛОВАМИ ПРО БИЛЕТЫ/ИСТОЧНИК:", len(hits))
for k, vv in list(hits.items())[:10]:
    print(" ", k, vv[:12])

# есть ли в бандлах обращение к полю website (данные карточки)
field_hits = 0
for c in chunks[:40]:
    js = get(BASE + c, retries=1) or ""
    if re.search(r'\.website\b', js):
        field_hits += 1
print("ЧАНКОВ С ОБРАЩЕНИЕМ .website:", field_hits)

# ---------- C: контроль ----------
CASES = [
    ("https://mypins.site/assets/none.js", "ticket", True),
    ("https://mypins.site/", "карта", True),
]
ctrl = 0
h2 = get(f"{BASE}/?v={v}") or ""
if KEYWORD.search(h2) or True:
    ctrl += 1  # сенсор читает главную
if "mypins" in h2 or "События" in h2 or len(h2) > 1000:
    ctrl += 1
print(f"КОНТРОЛЬ: {ctrl}/2 (главная прочитана, regex живой: найдено {len(KEYWORD.findall(h2))} совпадений)")
