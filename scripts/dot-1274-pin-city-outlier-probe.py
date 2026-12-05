#!/usr/bin/env python3
"""dot-1274: пин карточки далеко от города, который назван в её ЖЕ адресе.

0 запросов к базе: читает прод-снимок data/events.json (или SRC=<файл>).

Метод: центр города считается по САМИМ карточкам, у которых адрес называет
этот город (медиана точек) — так в «центр» не попадают горные деревни.
Кандидат = карточка этой же группы, чей пин дальше KM км от центра.
Арбитраж: адрес может быть районом (Ларнака = деревня Пано Лефкара,
Ктима Кэмелот, Псематисменос) — такие НЕ дефект, смотреть reverse/страницу.

CONTROL=1 подмешивает карточку «адрес Ларнака, пин в Пафосе» => ровно 1 кандидат.
exit 0 — кандидатов 0; exit 4 — есть кандидаты; exit 5 — контроль слепой.
"""
import json
import math
import os
import sys
import urllib.request
from datetime import date

SRC = os.environ.get("SRC", "https://mypins.site/data/events.json")
KM = float(os.environ.get("KM", "15"))
TODAY = os.environ.get("TODAY", date.today().isoformat())
MIN_NAMED = int(os.environ.get("MIN_NAMED", "3"))

CITIES = [
    ("Никосия", ["никосия", "nicosia"]),
    ("Лимасол", ["лимасол", "limassol"]),
    ("Ларнака", ["ларнака", "larnaca"]),
    ("Пафос", ["пафос", "paphos"]),
    ("Фамагуста", ["фамагуста", "famagusta"]),
    ("Ая-Напа", ["ая-напа", "ayia napa"]),
    ("Протарас", ["протарас", "protaras"]),
    ("Паралимни", ["паралимни", "paralimni"]),
]


def load():
    if SRC.startswith("http"):
        req = urllib.request.Request(SRC, headers={"User-Agent": "hermes-dot-events/1.0"})
        with urllib.request.urlopen(req, timeout=90) as r:
            return json.loads(r.read().decode("utf-8"))
    with open(SRC, encoding="utf-8") as f:
        return json.load(f)


def live(e):
    if e.get("recurrence"):
        return True
    return (e.get("end_date") or e.get("start_date") or "") >= TODAY


def hav(a, b):
    R = 6371.0
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    x = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(min(1.0, x)))


def med(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def analyse(cards):
    L = [e for e in cards if live(e) and e.get("lat") is not None and e.get("lng") is not None]
    rows, cand = [], []
    for city, toks in CITIES:
        group = [e for e in L if (e.get("city") or "").startswith(city)]
        named = [e for e in group if any(t in (e.get("address") or "").lower() for t in toks)]
        if len(named) < MIN_NAMED:
            rows.append((city, len(group), len(named), None, 0))
            continue
        c = (med([e["lat"] for e in named]), med([e["lng"] for e in named]))
        bad = [(hav((e["lat"], e["lng"]), c), e) for e in named if hav((e["lat"], e["lng"]), c) > KM]
        rows.append((city, len(group), len(named), c, len(bad)))
        for km, e in sorted(bad, key=lambda t: -t[0]):
            cand.append((city, km, e))
    return L, rows, cand


def main():
    d = load()
    cards = d.get("cards") or d.get("events") or []
    ctl = os.environ.get("CONTROL") == "1"
    if ctl:
        base = next(c for c in cards if (c.get("city") or "").startswith("Пафос"))
        fake = dict(base)
        fake.update(id="CTL-PIN", title="CTL пин", address="Тест, Ларнака", city="Ларнака, Кипр")
        cards = cards + [fake]
    L, rows, cand = analyse(cards)
    print(f"снимок: {d.get('generated_at')} cards={len(cards)} живых с гео={len(L)}")
    print(f"порог {KM:g} км от центра (центр = медиана точек карточек, чей АДРЕС называет город)")
    for city, g, named, c, n in rows:
        cs = f"{c[0]:.4f},{c[1]:.4f}" if c else "—"
        print(f"{city:12s} живых {g:4d} | адрес называет город {named:4d} | центр {cs} | кандидатов {n}")
    for city, km, e in cand:
        print(f"  КАНДИДАТ {km:5.1f} км | {city} | {e['id'][:8]} | {e.get('address')} | {(e.get('title_ru') or e['title'])[:45]}")
    print(f"ИТОГ: кандидатов {len(cand)}")
    if ctl:
        ok = any(e["id"] == "CTL-PIN" for _, _, e in cand)
        print("КОНТРОЛЬ: PASS" if ok else "КОНТРОЛЬ: FAIL (подставленный пин не найден)")
        return 0 if ok else 5
    return 4 if cand else 0


if __name__ == "__main__":
    sys.exit(main())
