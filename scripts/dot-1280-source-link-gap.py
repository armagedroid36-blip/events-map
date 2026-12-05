# -*- coding: utf-8 -*-
"""Замер класса: у ЖИВОЙ карточки нет ссылки на источник события, либо ссылка ведёт на корень сайта.
0 запросов к базе: прод-снимок витрины."""
import json, os, sys, datetime, collections, urllib.request, urllib.parse

SRC = os.environ.get("SRC", "https://mypins.site/data/events-full.json")
CTL = os.environ.get("CONTROL") == "1"
TODAY = datetime.date.today()

def load():
    if os.path.exists(SRC):
        return json.load(open(SRC, encoding="utf-8"))
    req = urllib.request.Request(SRC, headers={"User-Agent": "hermes-dot-events/1.0"})
    return json.load(urllib.request.urlopen(req, timeout=40))

d = load()
cards = d.get("cards") or d.get("events") or []
print("снимок:", d.get("generated_at"), "карточек:", len(cards))

def alive(c):
    s = c.get("end_date") or c.get("start_date")
    if not s:
        return False
    try:
        dd = datetime.date.fromisoformat(str(s)[:10])
    except Exception:
        return False
    return dd >= TODAY or bool(c.get("recurrence"))

def root_url(u):
    try:
        p = urllib.parse.urlparse(u)
    except Exception:
        return False
    return p.scheme in ("http", "https") and (p.path in ("", "/")) and not p.query

living = [c for c in cards if alive(c)]
print("живых:", len(living))
if CTL:
    living = living + [{"id": "ctl000000000000000000000000000000", "title_ru": "КОНТРОЛЬ без ссылки",
                        "city": "Лимасол, Кипр", "start_date": str(TODAY), "website": None},
                       {"id": "ctl111111111111111111111111111111", "title_ru": "КОНТРОЛЬ корень сайта",
                        "city": "Лимасол, Кипр", "start_date": str(TODAY), "website": "https://example.com/"}]

no_site, root_site = [], []
for c in living:
    w = (c.get("website") or "").strip()
    if not w or not w.startswith("http"):
        no_site.append(c)
    elif root_url(w):
        root_site.append(c)

print("БЕЗ ССЫЛКИ:", len(no_site), "| ССЫЛКА НА КОРЕНЬ:", len(root_site))
for name, lst in (("без ссылки", no_site), ("корень", root_site)):
    by = collections.Counter((c.get("city") or "?") for c in lst)
    print("  " + name + " по городам:", dict(by))
    for c in lst[:8]:
        print("   ", c.get("id", "")[:8], "|", (c.get("title_ru") or c.get("title") or "")[:55], "|", c.get("start_date"), "|", (c.get("website") or "")[:60])
