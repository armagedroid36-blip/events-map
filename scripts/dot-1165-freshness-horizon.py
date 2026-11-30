"""dot-1165: запас свежести витрины (0 запросов к базе Supabase).

Читает публичный снимок витрины (по умолчанию прод mypins.site/data/events.json)
и считает, сколько дней карта ещё будет показывать предстоящие события по
регионам, когда кончается размеченная афиша и сколько карточек уйдёт в архив.

Зачем: при блокере базы (402 egress) сбор не идёт, снимок стареет — нужен
дешёвый датчик «сколько осталось», а не вопрос владельцу вслепую.

Запуск:
  python scripts/dot-1165-freshness-horizon.py                # прод-снимок
  python scripts/dot-1165-freshness-horizon.py --local        # public/data/events.json
  python scripts/dot-1165-freshness-horizon.py --date 2026-12-05

Встроенный контроль сенсора (CASES) обязателен: без него «0 дефектов» не
считается результатом.
"""
import json
import sys
import datetime as dt
import urllib.request
import os
from collections import defaultdict

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.path.join(HERE, "public", "data", "events.json")
PROD = "https://mypins.site/data/events.json"


def has_rec(ev):
    r = ev.get("recurrence")
    return bool(r) and isinstance(r, dict) and bool(r.get("freq"))


def d(s):
    return dt.date.fromisoformat(s) if s else None


def live_until(ev):
    """Последний день, когда карточка ещё считается предстоящей/идущей (None = бессрочная серия)."""
    if has_rec(ev):
        return None
    ends = [x for x in (d(ev.get("end_date")), d(ev.get("start_date"))) if x]
    return max(ends) if ends else None


def alive(ev, today):
    if has_rec(ev):
        return True
    u = live_until(ev)
    return bool(u) and u >= today


BALI = ("убуд", "чангу", "семиньяк", "сангур", "денпасар", "табанан", "кута", "печету", "печату",
        "беноа", "джимбаран", "амед", "сидемен", "ловина", "nusa dua", "nuanu", "bali")
CYPRUS = ("кипр", "лимасол", "никосия", "ларнака", "пафос", "ая-напа", "паралимни", "протарас",
          "фамагуста", "полис", "ayia", "larnaca", "limassol", "nicosia", "paphos")


def region(ev):
    c = (ev.get("city") or "").lower()
    if any(k in c for k in BALI):
        return "Бали"
    if any(k in c for k in CYPRUS):
        return "Кипр"
    if "дананг" in c or "danang" in c or "đà nẵng" in c:
        return "Дананг"
    if "нячанг" in c or "nha trang" in c:
        return "Нячанг"
    return "вне геофокуса"


def sensor_control(today):
    cases = [
        ({"start_date": "2026-11-01", "recurrence": None}, False),
        ({"start_date": "2026-12-05", "recurrence": None}, True),
        ({"start_date": "2026-10-01", "end_date": "2026-12-20", "recurrence": None}, True),
        ({"start_date": "2026-08-01", "recurrence": {"freq": "daily"}}, True),
        ({"start_date": "2026-11-29", "recurrence": {}}, False),
        ({"start_date": "2026-11-01", "end_date": "2026-11-29", "recurrence": None}, False),
    ]
    bad = 0
    for ev, want in cases:
        if alive(ev, today) != want:
            bad += 1
            print("CONTROL FAIL", ev, "want", want)
    print(f"CONTROL {len(cases) - bad}/{len(cases)}")
    return bad == 0


def load(args):
    if "--local" in args:
        return json.load(open(LOCAL, encoding="utf-8")), f"local {LOCAL}"
    src = PROD + f"?v={int(dt.datetime.now().timestamp())}"
    with urllib.request.urlopen(src, timeout=60) as r:
        return json.loads(r.read().decode("utf-8")), "prod"


def main():
    args = sys.argv[1:]
    today = dt.date.today()
    if "--date" in args:
        today = dt.date.fromisoformat(args[args.index("--date") + 1])
    if not sensor_control(today):
        sys.exit(2)
    data, where = load(args)
    cards = data["cards"]
    print(f"источник: {where}; generated_at {data['generated_at']}; карточек {len(cards)}; сегодня {today}")

    per = defaultdict(lambda: {"alive": 0, "dead": 0, "rec": 0, "next7": 0, "next30": 0, "last": None})
    for ev in cards:
        p = per[region(ev)]
        if alive(ev, today):
            p["alive"] += 1
        else:
            p["dead"] += 1
        if has_rec(ev):
            p["rec"] += 1
        s = d(ev.get("start_date"))
        if s and s >= today:
            if (s - today).days <= 7:
                p["next7"] += 1
            if (s - today).days <= 30:
                p["next30"] += 1
        if s and (p["last"] is None or s > p["last"]):
            p["last"] = s

    total_alive = sum(p["alive"] for p in per.values())
    total_dead = sum(p["dead"] for p in per.values())
    print(f"ИТОГ: живых {total_alive}, прошедших (уйдут в архив) {total_dead} из {len(cards)}")
    print(f"{'регион':16}{'живых':>7}{'серий':>7}{'прошло':>8}{'+7дн':>6}{'+30дн':>7}  последняя start_date")
    for r, p in sorted(per.items(), key=lambda x: -x[1]["alive"]):
        print(f"{r:16}{p['alive']:7}{p['rec']:7}{p['dead']:8}{p['next7']:6}{p['next30']:7}  {p['last']}")

    print("\nразмеченная афиша (без бессрочных серий) — до какого дня:")
    for r in sorted(per):
        lasts = [live_until(ev) for ev in cards if region(ev) == r and not has_rec(ev)]
        lasts = [x for x in lasts if x]
        print(f"  {r:16} до {max(lasts) if lasts else None}")

    print("\nстарты по дням (вся карта, 14 дней):")
    byday = defaultdict(int)
    for ev in cards:
        s = d(ev.get("start_date"))
        if s and today <= s <= today + dt.timedelta(days=13):
            byday[s] += 1
    for i in range(14):
        day = today + dt.timedelta(days=i)
        print(f"  {day}  {byday.get(day, 0):3}")


if __name__ == "__main__":
    main()
