#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Зонд offline-класса «регулярная карточка, которую фронт не может отрисовать».

0 запросов к базе: прод-снимок mypins.site/data/events.json (?v=epoch).
Зачем: во Вьетнаме и на Бали после 402 остались ТОЛЬКО бессрочные серии; если
правило повтора битое, nextOccurrenceDate() возвращает start_date (прошлое),
isFinishedEvent() считает событие завершённым и карточка исчезает с карты молча.

Секции:
  A) freq вне {daily, weekly} — правило не распознаётся;
  B) weekly без days / с днями вне 1..7 — цикл поиска не находит дату;
  C) next по логике src/lib/recurrence.ts < сегодня (карточка невидима);
  D) сводка «живых» серий по городам (для контекста).
Логика повтора повторена 1:1 с src/lib/recurrence.ts (nextOccurrenceDate).
"""
import json, os, sys, time, urllib.request, urllib.error
from datetime import date, timedelta

SNAP = "https://mypins.site/data/events.json?v=%d" % int(time.time())
TODAY = date.today()


def load():
    req = urllib.request.Request(SNAP, headers={"User-Agent": "hermes-dot-events/1.0"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode("utf-8"))


def iso_day(iso):
    d = date.fromisoformat(iso[:10])
    return 7 if d.isoweekday() == 7 else d.isoweekday()


def next_occ(card, today):
    r = card.get("recurrence") or None
    first = (card.get("start_date") or "")[:10]
    if not r or not first:
        return first or None
    frm = first if first > today.isoformat() else today.isoformat()
    end = (card.get("end_date") or "")[:10]
    horizon = end if (end and end >= today.isoformat()) else (today + timedelta(days=90)).isoformat()
    d = date.fromisoformat(frm)
    guard = 0
    while d.isoformat() <= horizon and guard < 10000:
        if r.get("freq") == "daily":
            return d.isoformat()
        if iso_day(d.isoformat()) in (r.get("days") or []):
            return d.isoformat()
        d = d + timedelta(days=1)
        guard += 1
    return first


def classify(r):
    if not isinstance(r, dict) or not r:
        return None
    freq = r.get("freq")
    if freq == "daily":
        return "OK"
    if freq == "weekly":
        days = r.get("days") or []
        if not days or any((not isinstance(x, int)) or x < 1 or x > 7 for x in days):
            return "B"
        return "OK"
    return "A"


def main():
    snap = load()
    cards = snap.get("cards") or snap.get("events") or []
    if not cards:
        print("СБОЙ ЗАМЕРА: 0 карточек в снимке")
        return 3
    if (os.environ.get("CONTROL") or "") == "1":
        cards = list(cards) + [
            {"id": "ctlA00001", "city": "Тест", "start_date": "2026-12-01", "recurrence": {"freq": "monthly"}, "title": "CTL A"},
            {"id": "ctlB00002", "city": "Тест", "start_date": "2026-12-01", "recurrence": {"freq": "weekly"}, "title": "CTL B"},
            {"id": "ctlB00003", "city": "Тест", "start_date": "2026-12-01", "recurrence": {"freq": "weekly", "days": [0, 9]}, "title": "CTL B2"},
        ]
        print("КОНТРОЛЬ: добавлены 3 заведомо битых карточки (ожидание A>=1, B>=2)")
    rec = [c for c in cards if isinstance(c.get("recurrence"), dict) and c["recurrence"]]
    A = [c for c in rec if classify(c["recurrence"]) == "A"]
    B = [c for c in rec if classify(c["recurrence"]) == "B"]
    C = []
    for c in rec:
        if not (c.get("start_date") or ""):
            continue
        n = next_occ(c, TODAY)
        if not n or n < TODAY.isoformat():
            C.append((c, n))
    print("снимок:", snap.get("generated_at"), "карточек:", len(cards), "с recurrence:", len(rec))
    print("A (freq не распознан):", len(A))
    for c in A[:8]:
        print("   A", (c.get("id") or "")[:8], c.get("city"), repr(c.get("recurrence"))[:70], (c.get("title") or c.get("title_ru") or "")[:44])
    print("B (weekly без дней/дни вне 1..7):", len(B))
    for c in B[:8]:
        print("   B", (c.get("id") or "")[:8], c.get("city"), repr(c.get("recurrence"))[:70], (c.get("title") or c.get("title_ru") or "")[:44])
    print("C (следующее вхождение в прошлом => карточка невидима):", len(C))
    for c, n in C[:12]:
        print("   C", (c.get("id") or "")[:8], c.get("city"), "next=", n, "start=", (c.get("start_date") or "")[:10], (c.get("title") or c.get("title_ru") or "")[:40])
    # D: серии по городам
    by = {}
    for c in rec:
        city = c.get("city") or "?"
        by[city] = by.get(city, 0) + 1
    top = sorted(by.items(), key=lambda kv: -kv[1])[:12]
    print("D серии по городам:", ", ".join(f"{k} {v}" for k, v in top))
    bad = len(A) + len(B) + len(C)
    print("ИТОГ битых правил:", bad)
    return 0


if __name__ == "__main__":
    sys.exit(main())
