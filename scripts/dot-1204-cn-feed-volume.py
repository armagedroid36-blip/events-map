#!/usr/bin/env python
"""dot-1204: объём и горизонт ленты Cyprus Now (0 запросов к базе).
Пока база под 402, единственное, что можно измерить о будущем наполнении, — сама лента.
Выход: по городам — записей в ленте / в горизонте 120 дней / ближайшая и последняя дата / 7 и 30 дней.
Снимок витрины (public/data/events.json) для сверки НЕ используется: в нём только
переведённые названия (title_ru/title_en), поэтому точный дедуп с лентой по названию
невозможен — число «новых» по нему завышено и здесь не печатается.
"""
import json, time, urllib.request, datetime, sys, os

PROXY = "http://127.0.0.1:10809"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}
CITIES = ["limassol", "nicosia", "larnaca", "paphos", "famagusta", "ayia-napa", "protaras", "paralimni"]
DAYS = 120


def get(url, tries=3):
    for i in range(tries):
        try:
            r = opener.open(urllib.request.Request(url, headers=UA), timeout=45)
            return json.loads(r.read().decode("utf-8", "replace"))
        except Exception as e:
            if i == tries - 1:
                print("ERR", url, type(e).__name__, e, file=sys.stderr)
                return None
            time.sleep(2)


def main():
    today = datetime.date.today()
    horizon = today + datetime.timedelta(days=DAYS)
    feed = []
    for c in CITIES:
        off, cn = 0, 0
        while off < 1000:
            d = get(f"https://cyprusnow.app/api/events?city={c}&limit=200&offset={off}")
            if not d or not d.get("events"):
                break
            evs = d["events"]
            cn += len(evs)
            for ev in evs:
                feed.append(dict(ev, _city=c))
            if len(evs) < 200:
                break
            off += 200
            time.sleep(0.4)
        print(f"{c:12s} записей ленты: {cn}")
    got = []
    for ev in feed:
        sa = ev.get("start_at") or ev.get("date") or ""
        try:
            dt = datetime.datetime.fromisoformat(sa.replace("Z", "+00:00")).date()
        except Exception:
            continue
        if today <= dt <= horizon:
            got.append((ev["_city"], dt, ev.get("title") or ""))
    print(f"\nв горизонте {DAYS} дней: {len(got)}")
    for c in CITIES:
        rows = sorted([g for g in got if g[0] == c], key=lambda x: x[1])
        if not rows:
            print(f"{c:12s} 0")
            continue
        d7 = sum(1 for g in rows if g[1] <= today + datetime.timedelta(days=7))
        d30 = sum(1 for g in rows if g[1] <= today + datetime.timedelta(days=30))
        print(f"{c:12s} {len(rows):4d} | {rows[0][1]} → {rows[-1][1]} | 7д {d7} | 30д {d30}")
    out = os.path.expandvars(r"%LOCALAPPDATA%\Temp\dot1204-cn-feed.json")
    json.dump([{"city": c, "date": str(d), "title": t} for c, d, t in got], open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("фид сохранён:", out)


if __name__ == "__main__":
    main()
