#!/usr/bin/env python3
"""Сенсор «нет пустых дней» на замороженном снимке витрины (0 запросов к базе).

Считает по public/data/events.json (снимок GitHub Pages) для N дней вперёд:
сколько ПРЕДСТОЯЩИХ событий приходится на каждый день, отдельно не-серийные
(без recurrence) и все. Дефект — день без единого события (пользователь
открывает карту на завтра и видит пустоту).

Exit: 0 — пустых дней нет; 3 — есть пустые дни (печатает их); 4 — снимок не читается.
CONTROL=1 — подмешивает фейковое событие в заведомо пустой день и обязан
увидеть ровно этот день закрытым (проверка, что сенсор не слепой).
"""
import collections
import datetime
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SNAPSHOT = os.path.join(ROOT, "public", "data", "events.json")
DAYS = int(os.environ.get("DAYS", "15"))
TODAY = os.environ.get("TODAY")


def has_rec(c):
    r = c.get("recurrence")
    return isinstance(r, dict) and bool(r)


def load_cards(path=SNAPSHOT):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    cards = d.get("cards") if isinstance(d, dict) else d
    if not cards:
        raise SystemExit("СБОЙ ЗАМЕРА: 0 карточек в снимке")
    return cards, (d if isinstance(d, dict) else {})


def coverage(cards, today, days):
    nonrec = collections.Counter()
    allc = collections.Counter()
    for c in cards:
        sd = (c.get("start_date") or "")[:10]
        try:
            dt = datetime.date.fromisoformat(sd)
        except ValueError:
            continue
        if dt < today:
            continue
        allc[dt] += 1
        if not has_rec(c):
            nonrec[dt] += 1
    rows = []
    for i in range(days):
        day = today + datetime.timedelta(days=i)
        rows.append((day, nonrec.get(day, 0), allc.get(day, 0)))
    return rows


def main():
    cards, meta = load_cards()
    today = datetime.date.fromisoformat(TODAY) if TODAY else datetime.date.today()
    rows = coverage(cards, today, DAYS)
    empty = [str(d) for d, n, a in rows if a == 0]
    empty_nonrec = [str(d) for d, n, a in rows if n == 0]
    gen = (meta.get("meta") or {}).get("generated_at") or meta.get("generated_at") or "?"
    print(f"снимок: {gen}, карточек {len(cards)}, сегодня {today}")
    for d, n, a in rows:
        print(f"  {d}: не-серийных {n}, всего {a}")
    print(f"дней без ЛЮБЫХ событий: {len(empty)} {empty}")
    print(f"дней без не-серийных: {len(empty_nonrec)}")

    if os.environ.get("CONTROL") == "1":
        day = datetime.date(2099, 1, 1)
        fake = {"start_date": day.isoformat(), "recurrence": None}
        rows2 = coverage(list(cards) + [fake], today, 30000)
        got = [d for d, n, a in rows2 if a > 0 and d == day]
        print("CONTROL:", "PASS" if got else "СЛЕПОЙ", "— фейковый день виден" if got else "")
        return 0 if got else 1

    if not rows:
        return 4
    if empty:
        print("ДЕФЕКТ: пустые дни в ближайшие", DAYS, "дней")
        return 3
    print("вердикт: пустых дней нет")
    return 0


if __name__ == "__main__":
    sys.exit(main())
