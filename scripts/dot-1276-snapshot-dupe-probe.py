#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dot-1276: дубли витрины — одно название + один город + одна дата + одинаковое время, разные id.
0 запросов к базе: читает прод-снимок data/events-full.json.
CONTROL=1 подмешивает синтетическую пару-дубль.
"""
import json, os, re, sys, unicodedata

URL = "https://mypins.site/data/events-full.json"
CTL = os.environ.get("CONTROL") == "1"


def load():
    import urllib.request
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 dot-1276"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
    return data


def norm(t):
    t = (t or "").lower()
    t = unicodedata.normalize("NFKC", t)
    t = re.sub(r"[\W_]+", " ", t, flags=re.UNICODE)
    return " ".join(t.split())


def main():
    data = load()
    gen = data.get("generated_at") or data.get("meta", {}).get("generated_at")
    cards = data.get("cards") or data.get("events") or []
    if CTL:
        cards = cards + [
            {"id": "ctl-dup-1", "title": "Контрольный дубль события", "city": "Убуд, Бали",
             "start_date": "2026-12-20", "start_time": "19:00:00", "end_date": "2026-12-20",
             "website": "ctl.example/a", "slug_ru": "ctl-a"},
            {"id": "ctl-dup-2", "title": "Контрольный дубль события", "city": "Убуд, Бали",
             "start_date": "2026-12-20", "start_time": "19:00:00", "end_date": "2026-12-20",
             "website": "ctl.example/b", "slug_ru": "ctl-b"},
        ]
    groups = {}
    for c in cards:
        title = c.get("title_ru") or c.get("title") or c.get("title_en")
        key = (norm(title), (c.get("city") or "").strip(), c.get("start_date"))
        groups.setdefault(key, []).append(c)
    dup_pairs = []
    same_time = 0
    diff_time = 0
    for key, lst in groups.items():
        if len(lst) < 2:
            continue
        ids = {x.get("id") for x in lst}
        if len(ids) < 2:
            continue
        times = {(x.get("start_time") or "")[:5] for x in lst}
        if len(times) == 1:
            same_time += 1
        else:
            diff_time += 1
        dup_pairs.append((key, lst))
    print("снимок:", gen, "карточек:", len(cards))
    print("групп с >=2 id:", len(dup_pairs), "| одинаковое время:", same_time, "| разное время:", diff_time)
    for key, lst in sorted(dup_pairs, key=lambda kv: (kv[0][2] or "")):
        print("-" * 70)
        print("TITLE:", key[0][:90], "| CITY:", key[1], "| DATE:", key[2])
        for c in lst:
            print("   ", c.get("id"), "| time", (c.get("start_time") or "-"), "| end", c.get("end_date"),
                  "| rec:", "Y" if c.get("recurrence") else "n",
                  "| web:", (c.get("website") or "-")[-70:])
    if CTL:
        found = any("контрольный дубль события" in k[0] for k, _ in dup_pairs)
        print("КОНТРОЛЬ:", "PASS" if found else "FAIL")
        return 0 if found else 5
    # --- мягкая секция: тот же город+дата, >=3 общих значимых слова названия ---
    STOP = set("""event events live concert show party festival tour night music live музыка концерт
    вечер вечеринка фестиваль ночь шоу концерт тур лекция встреча выставка""".split())
    DAY = {"monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
           "понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"}
    byday = {}
    for c in cards:
        if not c.get("start_date"):
            continue
        byday.setdefault((c.get("city"), c.get("start_date")), []).append(c)
    soft = []
    for (city, day), lst in byday.items():
        if len(lst) < 2 or len(lst) > 60:
            continue
        toks = []
        for c in lst:
            w = {x for x in norm((c.get("title_ru") or c.get("title") or "") + " " +
                                 (c.get("title_en") or "")).split()
                 if len(x) >= 5 and x not in STOP and x not in DAY}
            toks.append(w)
        for i in range(len(lst)):
            for j in range(i + 1, len(lst)):
                common = toks[i] & toks[j]
                if len(common) >= 3:
                    soft.append((city, day, common, lst[i], lst[j]))
    print("МЯГКИХ ПАР (>=3 общих слова, город+дата):", len(soft))
    for city, day, common, a, b in soft[:12]:
        print("  *", city, day, sorted(common))
        print("     A", a.get("id"), (a.get("title_ru") or a.get("title"))[:70], "|", (a.get("website") or "-")[-50:])
        print("     B", b.get("id"), (b.get("title_ru") or b.get("title"))[:70], "|", (b.get("website") or "-")[-50:])
    if CTL:
        found = any(any("контрольный" in x for x in s[2]) for s in soft)
        print("КОНТРОЛЬ-МЯГКИЙ:", "PASS" if found else "FAIL")
    return 4 if dup_pairs else 0


if __name__ == "__main__":
    sys.exit(main())
