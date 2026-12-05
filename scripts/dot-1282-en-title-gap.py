#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dot-1282: класс «EN-страница события без английского названия».
0 запросов к базе: снимок витрины + страницы EN /event/.
CONTROL=1 подмешивает синтетическую карточку с пустым title_en.
"""
import json, os, re, sys, urllib.request, datetime

SNAP = "https://mypins.site/data/events-full.json"
TODAY = datetime.date(2026, 12, 6)
CTL = os.environ.get("CONTROL") == "1"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")
CACHE = os.path.join(os.environ.get("LOCALAPPDATA", "."), "Temp", "dot1282-snap.json")

def load():
    try:
        req = urllib.request.Request(SNAP, headers={"User-Agent": UA})
        raw = urllib.request.urlopen(req, timeout=60).read()
        data = json.loads(raw.decode("utf-8"))
        open(CACHE, "wb").write(raw)
        print("снимок: свежий", data.get("generated_at"))
        return data
    except Exception as e:
        print("снимок: сеть упала (%s), беру кэш" % e)
        return json.load(open(CACHE, encoding="utf-8"))

def d(s):
    try:
        return datetime.date.fromisoformat(str(s)[:10])
    except Exception:
        return None

def live(c):
    if c.get("recurrence"):
        return True
    e = d(c.get("end_date")) or d(c.get("start_date"))
    return bool(e and e >= TODAY)

CYR = re.compile(r"[\u0400-\u04FF]")
data = load()
cards = data.get("cards") or []
L = [c for c in cards if live(c)]

if CTL:
    L.append({"id": "ctl0000ctl", "title": "Synthetic Event", "title_ru": "Синтетика",
              "title_en": "", "slug_en": "synthetic", "city": "Никосия, Кипр",
              "start_date": "2026-12-20", "end_date": None, "recurrence": None})
    print("CONTROL: подмешана 1 синтетическая карточка")

def t_en(c):
    return (c.get("title_en") or "").strip()

empty = [c for c in L if not t_en(c)]
cyr_en = [c for c in L if t_en(c) and CYR.search(t_en(c))]
same = [c for c in L if t_en(c) and c.get("title_ru") and t_en(c) == c["title_ru"].strip()]
no_slug = [c for c in L if not (c.get("slug_en") or "").strip()]

print("карточек %d, живых %d" % (len(cards), len(L)))
print("без title_en: %d" % len(empty))
print("title_en с кириллицей: %d" % len(cyr_en))
print("title_en == title_ru: %d" % len(same))
print("без slug_en: %d" % len(no_slug))

def by_city(lst):
    m = {}
    for c in lst:
        m[c.get("city") or "?"] = m.get(c.get("city") or "?", 0) + 1
    return sorted(m.items(), key=lambda x: -x[1])[:8]

for name, lst in (("ПУСТОЙ title_en", empty), ("КИРИЛЛИЦА в title_en", cyr_en),
                  ("title_en==title_ru", same), ("НЕТ slug_en", no_slug)):
    if lst:
        print("\n-- %s: %d %s" % (name, len(lst), by_city(lst)))
        for c in lst[:8]:
            print("   %s | %s | %s | en=%r" % (str(c.get("id"))[:8], (c.get("city") or "?")[:22],
                                               (c.get("title_ru") or c.get("title") or "")[:48], t_en(c)[:40]))

# приёмка на проде: EN-страницы карточек без title_en
bad = (empty + cyr_en)[:4] if not CTL else (empty + cyr_en)[:4]
if bad:
    print("\n-- ПРОД: EN-страницы")
    for c in bad:
        sid = str(c.get("id") or "")
        slug = (c.get("slug_en") or "").strip()
        url = "https://mypins.site/en/event/%s/%s/" % (sid, slug)
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30)
            html = r.read().decode("utf-8", "replace")
        except Exception as e:
            print("   %s %s -> ОШИБКА %s" % (sid[:8], url[-40:], e))
            continue
        m = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.S)
        h1 = re.sub(r"<[^>]+>", "", m.group(1)).strip() if m else "(нет h1)"
        t = re.search(r"<title[^>]*>(.*?)</title>", html, re.S)
        tt = re.sub(r"<[^>]+>", "", t.group(1)).strip() if t else "(нет title)"
        print("   %s %d | h1=%r | cyr_h1=%s | title=%r" % (sid[:8], r.status, h1[:60],
                                                          bool(CYR.search(h1)), tt[:60]))
print("\nИТОГ: без title_en %d, кириллица %d, ==title_ru %d, без slug_en %d из %d живых"
      % (len(empty), len(cyr_en), len(same), len(no_slug), len(L)))
