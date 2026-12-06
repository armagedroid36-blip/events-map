#!/usr/bin/env python3
# Класс: качество поля recurrence у живых карточек (без запросов к базе).
# Сверка структуры с ожиданиями src/lib/recurrence.ts (freq daily/weekly/monthly, days 1..7 ISO).
import json, os, sys, datetime as dt

P = os.environ.get("SNAP") or os.path.join(os.environ["LOCALAPPDATA"], "Temp", "dot1296-eventsfull.json")
d = json.load(open(P, encoding="utf-8"))
cards = d.get("cards", [])
today = dt.date(2026, 12, 6)

OK_FREQ = {"daily", "weekly", "monthly"}
bad = []
stats = {"all": len(cards), "rec": 0, "freq": {}, "no_days": 0, "bad_day": 0, "dup_day": 0, "days_on_daily": 0}
live_rec = 0
for c in cards:
    r = c.get("recurrence")
    if r in (None, {}, []):
        continue
    stats["rec"] += 1
    if not isinstance(r, dict):
        bad.append((c["id"], "не объект", repr(r)[:60]))
        continue
    f = r.get("freq")
    stats["freq"][f] = stats["freq"].get(f, 0) + 1
    issues = []
    if f not in OK_FREQ:
        issues.append(f"freq={f!r}")
    days = r.get("days")
    if days is not None:
        if not isinstance(days, list):
            issues.append("days не список")
        else:
            if len(days) == 0 and f == "weekly":
                issues.append("weekly без дней")
            for x in days:
                if not isinstance(x, int) or not (1 <= x <= 7):
                    issues.append(f"день вне 1..7: {x!r}")
                    break
            if len(set(days)) != len(days):
                stats["dup_day"] += 1
                issues.append("повтор дня")
            if f == "daily" and days:
                stats["days_on_daily"] += 1
                issues.append("days у daily")
    elif f == "weekly":
        stats["no_days"] += 1
        issues.append("weekly без поля days")
    # живость: серия бессрочная, но start_date должна быть валидной датой
    try:
        sd = dt.date.fromisoformat(str(c.get("start_date"))[:10])
    except Exception:
        issues.append("битая start_date")
        sd = None
    if sd is None:
        pass
    # лишние ключи
    extra = set(r) - {"freq", "days"}
    if extra:
        issues.append("лишние ключи: " + ",".join(sorted(extra)))
    if sd is not None:
        live_rec += 1
    if issues:
        bad.append((c["id"], "; ".join(issues), json.dumps(r, ensure_ascii=False)[:80]))

print(f"СНИМОК: {d.get('generated_at')} | карточек {stats['all']}")
print(f"recurrence: {stats['rec']} (валидная дата {live_rec}) | freq {stats['freq']}")
print(f"weekly без days: {stats['no_days']} | повторов дня: {stats['dup_day']} | days у daily: {stats['days_on_daily']}")
print(f"ДЕФЕКТОВ: {len(bad)}")
for b in bad[:25]:
    print("  -", b[0][:8], "|", b[1], "|", b[2])

if os.environ.get("CONTROL") == "1":
    ctl = [
        {"id": "ctl-1", "recurrence": {"freq": "everyday", "days": [1]}, "start_date": "2026-12-10"},
        {"id": "ctl-2", "recurrence": {"freq": "weekly"}, "start_date": "2026-12-10"},
        {"id": "ctl-3", "recurrence": {"freq": "weekly", "days": [0, 8]}, "start_date": "2026-12-10"},
        {"id": "ctl-4", "recurrence": {"freq": "weekly", "days": [2, 2]}, "start_date": "2026-12-10"},
        {"id": "ctl-5", "recurrence": {"freq": "daily", "days": [1]}, "start_date": "2026-12-10"},
        {"id": "ctl-ok", "recurrence": {"freq": "weekly", "days": [1, 4]}, "start_date": "2026-12-10"},
    ]
    cards.extend(ctl)
    d2 = {"cards": cards}
    json.dump(d2, open(os.path.join(os.environ["LOCALAPPDATA"], "Temp", "dot1298-ctl.json"), "w", encoding="utf-8"), ensure_ascii=True)
    print("КОНТРОЛЬ: подмешано 6 (5 битых + 1 верная) — перезапуск с SNAP=<ctl.json> должен дать ДЕФЕКТОВ +5")
