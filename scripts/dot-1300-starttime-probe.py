"""dot-1300: живые карточки БЕЗ времени начала (start_time пусто) + '23:59' заглушки.

0 запросов к базе: прод data/events.json (даты), data/events-full.json (поля времени).
CONTROL=1 подмешивает 3 битые карточки (нет времени, 23:59, кривой формат) и печатает дельту.
"""
import json, os, sys, datetime

TEMP = os.environ.get("LOCALAPPDATA", "") + "\\Temp"
EV = os.path.join(TEMP, "dot1300-events.json")
FULL = os.path.join(TEMP, "dot1300-full.json")
CTL = os.environ.get("CONTROL") == "1"
today = datetime.date.today()

ev = json.load(open(EV, encoding="utf-8"))
full = json.load(open(FULL, encoding="utf-8"))
byid = {c["id"]: c for c in full["cards"]}

def living(c):
    if c.get("recurrence"):
        return True
    d = c.get("end_date") or c.get("start_date")
    return bool(d) and d >= today.isoformat()

live = [c for c in ev["cards"] if living(c)]
print(f"снимок прод: {ev.get('generated_at')} | карточек {len(ev['cards'])} | живых {len(live)}")

no_time, stub, badfmt = [], [], []
for c in live:
    t = c.get("start_time")
    if not t:
        no_time.append(c)
    elif t.startswith("23:59"):
        stub.append(c)
    else:
        hh, mm = (t.split(":") + ["", ""])[:2]
        if not (hh.isdigit() and mm.isdigit() and 0 <= int(hh) < 24 and 0 <= int(mm) < 60):
            badfmt.append(c)

def tag(c):
    f = byid.get(c["id"], {})
    src = (f.get("website") or "")[:48]
    return (c["id"][:8], c.get("start_date"), c.get("city"), (c.get("title_ru") or c.get("title") or "")[:42], repr(c.get("start_time")), src)

print(f"без start_time: {len(no_time)} | '23:59' заглушка: {len(stub)} | кривой формат: {len(badfmt)}")
from collections import Counter
print("без времени по городам:", Counter(c.get("city") for c in no_time).most_common(12))
print("без времени по хостам:", Counter((c.get("website") or "") .split("/")[2] if (c.get("website") or "").startswith("http") else "-" for c in no_time).most_common(12))
for c in no_time[:15]:
    print("  NO_TIME", *tag(c))
for c in stub[:8]:
    print("  STUB23:59", *tag(c))
for c in badfmt[:5]:
    print("  BADFMT", *tag(c))

if CTL:
    base = dict(no_time=len(no_time), stub=len(stub), bad=len(badfmt))
    fake = [
        {"id": "ctl00001", "start_time": None, "city": "CTL", "title_ru": "контроль без времени", "start_date": today.isoformat()},
        {"id": "ctl00002", "start_time": "23:59:59", "city": "CTL", "title_ru": "контроль заглушка", "start_date": today.isoformat()},
        {"id": "ctl00003", "start_time": "9:75", "city": "CTL", "title_ru": "контроль формат", "start_date": today.isoformat()},
    ]
    for c in fake:
        t = c["start_time"]
        if not t:
            no_time.append(c)
        elif t.startswith("23:59"):
            stub.append(c)
        else:
            hh, mm = (t.split(":") + ["", ""])[:2]
            if not (hh.isdigit() and mm.isdigit() and 0 <= int(hh) < 24 and 0 <= int(mm) < 60):
                badfmt.append(c)
    got = dict(no_time=len(no_time), stub=len(stub), bad=len(badfmt))
    ok = all(got[k] == base[k] + 1 for k in base)
    print("КОНТРОЛЬ:", "PASS" if ok else "FAIL", base, "->", got)
    if not ok:
        sys.exit(1)
