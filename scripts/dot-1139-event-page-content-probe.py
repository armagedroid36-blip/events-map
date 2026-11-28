#!/usr/bin/env python3
"""dot-1139: содержимое детальной страницы события против карточки.

Класс: статическая страница /event/<uuid>/<slug>/ обязана печатать то, что
лежит в карточке витрины — заголовок (H1), дату начала, город и место/адрес.
Измеряем 40 страниц из sitemap, у которых uuid есть в снимке витрины.

0 запросов к базе: данные — sitemap.xml + data/events.json (снимок прод-витрины).

Секции:
  A) контроль сенсора (CASES)
  B) инвентарь: sitemap, снимок, пересечение по uuid
  C) выборка 40 RU event-страниц (seed 1139)
  D) по каждой странице: 200, H1, совпадение H1 с названием карточки,
     дата начала, город, место, тонкий текст
  E) сводка дефектов

Запуск: python scripts/dot-1139-event-page-content-probe.py
"""
import json
import random
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
SITE = BASE
SEED = 1139
SAMPLE = 40
UA = ("Mozilla/5.0 (Linux; Android 13; SM-A525F) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")

MONTHS_RU = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля",
             "августа", "сентября", "октября", "ноября", "декабря"]


def norm(s):
    s = (s or "").lower().replace("ё", "е")
    s = re.sub(r"[^0-9a-zа-я\u0370-\u03ff]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def words(s):
    return [w for w in norm(s).split() if len(w) > 2]


def title_match(h1, card):
    """H1 совпадает с названием карточки (любой алиас) по содержательным словам."""
    hn = norm(h1)
    if not hn:
        return False, "нет H1"
    for key in ("title_ru", "title", "title_en"):
        t = norm(card.get(key))
        if t and t == hn:
            return True, key
    hw = set(words(h1))
    best = 0.0
    best_key = None
    for key in ("title_ru", "title", "title_en"):
        tw = set(words(card.get(key)))
        if not tw or not hw:
            continue
        ov = len(hw & tw) / max(1, min(len(hw), len(tw)))
        if ov > best:
            best, best_key = ov, key
    return best >= 0.75, f"{best_key}:{best:.2f}"


def ru_date(iso):
    try:
        y, m, d = iso.split("-")[:3]
        return f"{int(d)} {MONTHS_RU[int(m) - 1]} {y}"
    except Exception:
        return None


def dates_in_text(txt):
    """Все даты вида «3 декабря 2026» в тексте."""
    out = []
    for m in re.finditer(r"\b(\d{1,2})\s+(" + "|".join(MONTHS_RU) + r")\s+(\d{4})\b", txt):
        try:
            out.append(f"{int(m.group(1))} {m.group(2)} {int(m.group(3))}")
        except Exception:
            pass
    return out


def weekday_of(ru_d):
    """День недели (0=Пн) для строки «3 декабря 2026»."""
    try:
        d, mon, y = ru_d.split()
        mm = MONTHS_RU.index(mon) + 1
        import datetime
        return datetime.date(int(y), mm, int(d)).weekday()
    except Exception:
        return None


def visible_text(html):
    t = re.sub(r"<(script|style|noscript)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
    t = re.sub(r"<!--.*?-->", " ", t, flags=re.S)
    t = re.sub(r"<[^>]+>", " ", t)
    t = t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&quot;", '"')
    return re.sub(r"\s+", " ", t).strip()


def h1_of(html):
    m = re.search(r"<h1[^>]*>(.*?)</h1>", html, flags=re.S | re.I)
    if not m:
        return None
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m.group(1))).strip()


def fetch(url, tries=2):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                       "Accept-Language": "ru,en;q=0.8"})
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.0 + i)
    return 0, str(last)


# ---------- A) контроль сенсора ----------
CASES = [
    # (что проверяем, вход, ожидание)
    ("norm пунктуация", norm("Фестиваль «Радуга» — 2026!"), "фестиваль радуга 2026"),
    ("title exact", title_match("Настрой свое тело и позвоночник",
                                {"title": "Настрой своё тело и позвоночник"})[0], True),
    ("title en alias", title_match("Handstand Workshop: Vivienne Zeng",
                                   {"title": "Мастер-класс по стойке",
                                    "title_en": "Handstand Workshop - Vivienne Zeng"})[0], True),
    ("title чужой", title_match("Совсем другое событие про кино",
                                {"title": "Настрой свое тело и позвоночник"})[0], False),
    ("title пустой", title_match("", {"title": "X y z"})[0], False),
    ("ru_date", ru_date("2026-11-27"), "27 ноября 2026"),
    ("ru_date январь", ru_date("2027-01-05"), "5 января 2027"),
    ("h1 extract", h1_of("<div><h1 class='a'>Заголовок <b>тест</b></h1></div>"), "Заголовок тест"),
    ("h1 нет", h1_of("<div>без заголовка</div>"), None),
    ("visible", visible_text("<style>x{}</style><p>Привет&nbsp;мир</p>"), "Привет мир"),
    ("dates_in_text", dates_in_text("3 декабря 2026, 11:00. И ещё 1 мая 2027"),
     ["3 декабря 2026", "1 мая 2027"]),
    ("weekday 3.12.2026", weekday_of("3 декабря 2026"), 3),
    ("weekday 29.11.2026", weekday_of("29 ноября 2026"), 6),
]


def control():
    bad = 0
    for name, got, exp in CASES:
        ok = (got == exp)
        if not ok:
            bad += 1
            print(f"  CONTROL FAIL {name}: got={got!r} exp={exp!r}")
    print(f"A) контроль сенсора: {len(CASES) - bad}/{len(CASES)}")
    return bad == 0


def main():
    if not control():
        print("сенсор неисправен — замер не считается")
        return 2

    epoch = int(time.time())
    st, sm = fetch(f"{SITE}/sitemap.xml?v={epoch}")
    if st != 200:
        print(f"sitemap не прочитан: {st}")
        return 1
    locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)
    ev = [(u, re.search(r"/event/([0-9a-f-]{36})/", u)) for u in locs]
    ev = [(u, m.group(1)) for u, m in ev if m]
    ru = [(u, i) for u, i in ev if "/en/event/" not in u]

    st, sn = fetch(f"{SITE}/data/events.json?v={epoch}")
    if st != 200:
        print(f"снимок не прочитан: {st}")
        return 1
    data = json.loads(sn)
    cards = {c["id"]: c for c in data.get("cards") or []}
    print(f"B) sitemap: {len(locs)} URL, event {len(ev)} (RU {len(ru)}); "
          f"снимок {data.get('generated_at')} карточек {len(cards)}")

    both = [(u, i) for u, i in ru if i in cards]
    print(f"   страниц RU в снимке: {len(both)}")
    if not both:
        print("нет пересечения sitemap и снимка — замер невозможен")
        return 1

    rnd = random.Random(SEED)
    sample = rnd.sample(both, min(SAMPLE, len(both)))
    print(f"C) выборка {len(sample)} страниц (seed {SEED})")

    def check(item):
        url, uid = item
        c = cards[uid]
        st, html = fetch(url)
        row = {"id": uid[:8], "url": url, "status": st, "problems": []}
        if st != 200:
            row["problems"].append(f"статус {st}")
            return row
        txt = visible_text(html)
        h1 = h1_of(html)
        ok, why = title_match(h1, c)
        row["h1"] = h1
        if not ok:
            row["problems"].append(f"H1 не совпал ({why})")
        d = ru_date(c.get("start_date"))
        row["date_expected"] = d
        rec = c.get("recurrence") or None
        if rec:
            # у серии печатается БЛИЖАЙШЕЕ вхождение, а не start_date (питфол 1133):
            # проверяем, что печатаемая дата попадает на день недели серии
            days = set(rec.get("days") or [])
            found = dates_in_text(txt)
            if not found:
                row["problems"].append("нет печатаемой даты")
            elif days:
                # в recurrence.days дни 1-based (1=Пн, 7=Вс), а weekday() 0-based
                ok_days = set()
                for x in found:
                    wd = weekday_of(x)
                    if wd is None:
                        continue
                    ok_days.add(wd + 1)
                    if wd == 6:
                        ok_days.add(7)
                if not (ok_days & days):
                    row["problems"].append(f"дата вне дней серии {sorted(days)}")
        elif d and d not in txt:
            row["problems"].append(f"нет даты «{d}»")
        city = (c.get("city") or "").split(",")[0].strip()
        if city and norm(city) and norm(city) not in norm(txt):
            row["problems"].append(f"нет города «{city}»")
        addr = (c.get("address") or "").split(",")[0].strip()
        if len(addr) >= 5 and norm(addr) and norm(city) not in norm(addr):
            if norm(addr) not in norm(txt):
                row["problems"].append(f"нет места «{addr}»")
        row["len"] = len(txt)
        if len(txt) < 300:
            row["problems"].append(f"тонкий текст {len(txt)}")
        return row

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=12) as ex:
        rows = list(ex.map(check, sample))
    dt = time.time() - t0

    print(f"D) проверено {len(rows)} страниц за {dt:.0f} с; ошибок сети "
          f"{sum(1 for r in rows if r['status'] == 0)}")
    bad = [r for r in rows if r["problems"]]
    print(f"E) дефектов: {len(bad)} из {len(rows)}")
    for r in bad:
        print(f"  - {r['id']} {r['problems']} :: {r['url']}")
    lens = sorted(r.get("len", 0) for r in rows if r["status"] == 200)
    if lens:
        print(f"   длина видимого текста: min {lens[0]}, медиана {lens[len(lens)//2]}, max {lens[-1]}")
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
