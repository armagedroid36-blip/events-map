#!/usr/bin/env python3
"""Запас времени витрины по городам (0 запросов к базе).

Читает прод-снимок data/events.json и для каждого города считает:
живые карточки (конец события >= сегодня ИЛИ есть правило повтора),
сколько из них истекает в течение 7/14/30/60 дней, последнюю дату
живого РАЗОВОГО события и признак «город держится только сериями».

Дефект-класс: город, у которого последнее разовое событие уже прошло,
а серий нет — он опустеет, и это видно до того, как опустеет.
CONTROL=1 подмешивает синтетический город-пустышку.
"""
import json, os, sys, urllib.request
from datetime import date, timedelta

TODAY = date.today()
URL = os.environ.get("SRC", "https://mypins.site/data/events.json")


def load():
    if os.path.isfile(URL):
        return json.load(open(URL, encoding="utf-8"))
    for _ in range(3):
        try:
            with urllib.request.urlopen(URL, timeout=60) as r:
                return json.loads(r.read().decode())
        except Exception as e:
            last = e
    local = os.path.join(os.environ.get("LOCALAPPDATA", "."), "Temp", "dot1275-events2.json")
    if os.path.isfile(local):
        print(f"[КЭШ] {local} ({last})")
        return json.load(open(local, encoding="utf-8"))
    raise SystemExit(f"СБОЙ ЗАМЕРА: {last}")


def has_rule(rec):
    if not isinstance(rec, dict):
        return False
    if not rec.get("freq"):
        return False
    if rec.get("freq") == "weekly" and not rec.get("days"):
        return False
    return True


def live(c):
    s, e = c.get("start_date"), c.get("end_date")
    if has_rule(c.get("recurrence")):
        return True
    last = e or s
    if not last:
        return False
    try:
        return date.fromisoformat(last[:10]) >= TODAY
    except ValueError:
        return False


def last_date(c):
    d = c.get("end_date") or c.get("start_date")
    try:
        return date.fromisoformat(d[:10]) if d else None
    except ValueError:
        return None


def main():
    data = load()
    cards = data.get("cards") or []
    if not cards:
        raise SystemExit("СБОЙ ЗАМЕРА: снимок пуст")
    gen = data.get("generated_at", "?")
    if os.environ.get("CONTROL") == "1":
        cards = cards + [{"city": "Контроль-Сити, Кипр", "title": "фейк", "start_date": "2020-01-01",
                          "end_date": None, "recurrence": None}]
    cities = {}
    for c in cards:
        st = cities.setdefault(c.get("city") or "?", {"live": 0, "series": 0, "past": 0,
                                                      "exp7": 0, "exp14": 0, "exp30": 0, "exp60": 0,
                                                      "last": None})
        if live(c):
            st["live"] += 1
            if has_rule(c.get("recurrence")):
                st["series"] += 1
                continue
            d = last_date(c)
            if not d:
                continue
            st["last"] = d if st["last"] is None else max(st["last"], d)
            for n in (7, 14, 30, 60):
                if d <= TODAY + timedelta(days=n):
                    st[f"exp{n}"] += 1
        else:
            st["past"] += 1

    print(f"снимок: {gen}, карточек {len(cards)}, сегодня {TODAY}")
    print(f"{'город':28} {'живых':>5} {'серий':>5} {'разовых':>7} {'пр7':>4} {'пр14':>4} {'пр30':>4} {'последнее':>11}")
    rows = sorted(cities.items(), key=lambda kv: (kv[1]["live"], kv[0]))
    empty_soon, series_only, dead = [], [], []
    for city, s in rows:
        oneoff = s["live"] - s["series"]
        last = s["last"].isoformat() if s["last"] else "—"
        print(f"{city:28} {s['live']:5} {s['series']:5} {oneoff:7} {s['exp7']:4} {s['exp14']:4} {s['exp30']:4} {last:>11}")
        if s["live"] == 0:
            dead.append(city)
        elif oneoff == 0 and s["series"] == 0:
            dead.append(city)
        elif oneoff == 0:
            series_only.append(city)
        elif s["last"] and s["last"] <= TODAY + timedelta(days=14):
            empty_soon.append((city, s["last"].isoformat()))
    print(f"\nВСЕГО городов {len(rows)}, живых карточек {sum(s['live'] for s in cities.values())}, "
          f"прошедших {sum(s['past'] for s in cities.values())}")
    print(f"ПУСТЫЕ (0 живых): {len(dead)} {dead if dead else ''}")
    print(f"ТОЛЬКО СЕРИИ: {len(series_only)} {series_only if series_only else ''}")
    print(f"РАЗОВЫЕ КОНЧАЮТСЯ <=14 ДНЕЙ: {len(empty_soon)} {empty_soon if empty_soon else ''}")
    if os.environ.get("CONTROL") == "1":
        ok = "Контроль-Сити, Кипр" in dead
        print(f"КОНТРОЛЬ: {'PASS' if ok else 'FAIL — подставленный город не найден'}")
        return 0 if ok else 5
    return 4 if dead else 0


if __name__ == "__main__":
    sys.exit(main())
