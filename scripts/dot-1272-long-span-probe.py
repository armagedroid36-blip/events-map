#!/usr/bin/env python3
"""dot-1272: живые карточки-«многодневки» без повтора и признак ГАСТРОЛЬНОГО ОКНА.

Класс: агрегатор печатает ОКНО ТУРА (start..end всей гастроли) как одно событие
в одном городе. Признак — одна и та же пара (start_date, end_date) у карточек в
РАЗНЫХ городах. Легитимные многодневки (выставка, рождественская деревня, ярмарка)
живут в ОДНОМ городе или имеют общий сезон, но тогда названия разные по деревням.

0 запросов к базе: читает прод-снимок events-full.json (SRC) или URL.
CONTROL=1 подмешивает синтетическую пару одного окна в двух городах — обязан показать.

Запуск: SRC=<файл|url> python scripts/dot-1272-long-span-probe.py
"""
import json, os, sys, urllib.request
from datetime import date, timedelta

LIMIT = int(os.environ.get("LIMIT", "7"))
SRC = os.environ.get("SRC", "https://mypins.site/data/events-full.json")
CTL = os.environ.get("CONTROL") == "1"


def load():
    if SRC.startswith("http"):
        req = urllib.request.Request(SRC, headers={"User-Agent": "hermes-dot-events/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    with open(SRC, encoding="utf-8") as f:
        return json.load(f)


def d(s):
    try:
        return date.fromisoformat(str(s)[:10]) if s else None
    except Exception:
        return None


def has_rule(rec):
    return isinstance(rec, dict) and bool(rec.get("freq") or rec.get("days") or rec.get("interval"))


data = load()
cards = data.get("cards") or data.get("events") or []
today = date.today()
print(f"снимок: {data.get('generated_at')} карточек {len(cards)}")

rows = []
for c in cards:
    if has_rule(c.get("recurrence")):
        continue
    sd, ed = d(c.get("start_date")), d(c.get("end_date"))
    if not sd or not ed or ed < today or (ed - sd).days <= LIMIT:
        continue
    rows.append((str(sd), str(ed), c))

if CTL:
    base = today + timedelta(days=3)
    for city, wid in (("КОНТРОЛЬ-А, Кипр", "ctl-a"), ("КОНТРОЛЬ-Б, Кипр", "ctl-b")):
        rows.append((str(base), str(base + timedelta(days=10)),
                     {"id": wid, "city": city, "title": f"КОНТРОЛЬ окно {wid}",
                      "website": "ctl", "start_date": str(base),
                      "end_date": str(base + timedelta(days=10))}))

groups = {}
for sd, ed, c in rows:
    groups.setdefault((sd, ed), []).append(c)

multi = {k: v for k, v in groups.items() if len({x.get("city") for x in v}) > 1}
print(f"многодневок (>{LIMIT} дн, живых, без повтора): {len(rows)}; окон: {len(groups)}; "
      f"окон в 2+ городах: {len(multi)}")
for (sd, ed), v in sorted(multi.items()):
    print(f"\nОКНО {sd}→{ed}  карточек {len(v)}  городов {len({x.get('city') for x in v})}")
    for x in v:
        print(f"   {x.get('city')} | {str(x.get('title'))[:80]} | {str(x.get('website'))[:80]}")

if CTL:
    ok = any(x.get("id") == "ctl-a" for v in multi.values() for x in v)
    print("\nКОНТРОЛЬ:", "PASS" if ok else "FAIL")
    sys.exit(0 if ok else 5)
