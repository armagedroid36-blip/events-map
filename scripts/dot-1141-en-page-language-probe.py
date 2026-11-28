#!/usr/bin/env python3
"""dot-1141: английская версия детальной страницы события не должна быть на русском.

Класс: /en/event/<uuid>/<slug>/ обязана быть англоязычной — <html lang="en">,
H1 из title_en, дата в английском формате («3 December 2026»), в видимом тексте
нет русского текста (кириллица допустима только в именах собственных/адресах,
поэтому считаем долю кириллицы и отдельно — кириллицу в H1 при живом title_en).

0 запросов к базе: sitemap.xml + data/events.json (снимок прод-витрины) + HTML.

Секции:
  A) контроль сенсора (CASES)
  B) инвентарь sitemap/снимок, парность RU-EN по uuid
  C) выборка EN-страниц (seed)
  D) по каждой: статус, lang, H1, английская дата, доля кириллицы, H1 кириллицей
  E) сводка дефектов с разбивкой по признаку

Запуск: python scripts/dot-1141-en-page-language-probe.py [--sample=80]
"""
import json
import random
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

SITE = "https://mypins.site"
SEED = 1141
SAMPLE = 80
UA = ("Mozilla/5.0 (Linux; Android 13; SM-A525F) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")

MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July",
             "August", "September", "October", "November", "December"]


def cyr_ratio(text):
    """Доля кириллических букв среди всех букв текста."""
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return 0.0
    cyr = [c for c in letters if "\u0400" <= c <= "\u04ff"]
    return len(cyr) / len(letters)


def has_cyr(text):
    return bool(re.search(r"[\u0400-\u04ff]", text or ""))


def lang_of(html):
    m = re.search(r"<html[^>]*\blang=[\"']([a-zA-Z_-]+)", html or "")
    return m.group(1).lower() if m else None


def en_date(iso):
    """Английский формат страницы: «November 28, 2026» (Месяц Д, ГГГГ)."""
    try:
        y, m, d = iso.split("-")[:3]
        return f"{MONTHS_EN[int(m) - 1]} {int(d)}, {y}"
    except Exception:
        return None


def en_dates_in_text(txt):
    out = []
    for m in re.finditer(r"(?<![A-Za-z])(" + "|".join(MONTHS_EN) + r")\s+(\d{1,2}),\s*(\d{4})(?!\d)", txt):
        try:
            import datetime
            mm = MONTHS_EN.index(m.group(1)) + 1
            dt = datetime.date(int(m.group(3)), mm, int(m.group(2)))
            out.append((f"{m.group(1)} {int(m.group(2))}, {dt.year}", dt.weekday() + 1))
        except Exception:
            pass
    return out


def visible_text(html):
    t = re.sub(r"<(script|style|noscript)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
    t = re.sub(r"<!--.*?-->", " ", t, flags=re.S)
    t = re.sub(r"<[^>]+>", " ", t)
    t = t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'")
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
                                                       "Accept-Language": "en,ru;q=0.5"})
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
    ("cyr_ratio ru", round(cyr_ratio("Праздник в Убуде"), 2), 1.0),
    ("cyr_ratio en", cyr_ratio("Festival in Ubud"), 0.0),
    ("cyr_ratio mix", round(cyr_ratio("Ubud Фестиваль праздник в храме"), 2), 0.85),
    ("cyr_ratio empty", cyr_ratio("123 ---"), 0.0),
    ("has_cyr да", has_cyr("Привет"), True),
    ("has_cyr нет", has_cyr("Hello, world"), False),
    ("has_cyr греческий не русский", has_cyr("Πανηγύρι στη Λεμεσό"), False),
    ("lang en", lang_of('<html lang="en">'), "en"),
    ("lang ru", lang_of("<html lang='ru-RU'>"), "ru-ru"),
    ("lang нет", lang_of("<html>"), None),
    ("en_date", en_date("2026-12-03"), "December 3, 2026"),
    ("en_date январь", en_date("2027-01-05"), "January 5, 2027"),
    ("en_dates", [x[0] for x in en_dates_in_text("November 28, 2026, 6:00 PM")], ["November 28, 2026"]),
    ("en_dates weekday", en_dates_in_text("November 29, 2026")[0][1], 7),
    ("h1", h1_of("<h1 class='x'>Some <b>Title</b></h1>"), "Some Title"),
    ("visible", visible_text("<style>a{}</style><p>Hello&nbsp;world</p>"), "Hello world"),
]


def control():
    bad = 0
    for name, got, exp in CASES:
        if got != exp:
            bad += 1
            print(f"  CONTROL FAIL {name}: got={got!r} exp={exp!r}")
    print(f"A) контроль сенсора: {len(CASES) - bad}/{len(CASES)}")
    return bad == 0


def main():
    sample_n = SAMPLE
    for a in sys.argv[1:]:
        if a.startswith("--sample="):
            sample_n = int(a.split("=", 1)[1])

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
    en = [(u, i) for u, i in ev if "/en/event/" in u]
    ru = [(u, i) for u, i in ev if "/en/event/" not in u]
    ru_ids = {i for _, i in ru}

    st, sn = fetch(f"{SITE}/data/events.json?v={epoch}")
    if st != 200:
        print(f"снимок не прочитан: {st}")
        return 1
    data = json.loads(sn)
    cards = {c["id"]: c for c in data.get("cards") or []}
    print(f"B) sitemap {len(locs)} URL, event {len(ev)} (RU {len(ru)} / EN {len(en)}); "
          f"снимок {data.get('generated_at')}, карточек {len(cards)}")

    both = [(u, i) for u, i in en if i in cards and i in ru_ids]
    print(f"   страниц EN с карточкой и RU-парой: {len(both)}")
    if not both:
        print("нет пересечения — замер невозможен")
        return 1

    rnd = random.Random(SEED)
    sample = rnd.sample(both, min(sample_n, len(both)))
    print(f"C) выборка {len(sample)} EN-страниц (seed {SEED})")

    def check(item):
        url, uid = item
        c = cards[uid]
        st, html = fetch(url)
        r = {"id": uid[:8], "url": url, "status": st, "problems": []}
        if st != 200:
            r["problems"].append(f"статус {st}")
            return r
        txt = visible_text(html)
        h1 = h1_of(html)
        r["lang"] = lang_of(html)
        r["h1"] = h1
        r["len"] = len(txt)
        r["cyr_all"] = round(cyr_ratio(txt), 3)
        if r["lang"] not in ("en", "en-us", "en-gb"):
            r["problems"].append(f"lang {r['lang']}")
        if not h1:
            r["problems"].append("нет H1")
        elif has_cyr(h1) and (c.get("title_en") or "").strip():
            r["problems"].append("H1 кириллицей при живом title_en")
        d = en_date(c.get("start_date"))
        r["date_expected"] = d
        rec = c.get("recurrence") or None
        found = en_dates_in_text(txt)
        if rec:
            # у серии печатается БЛИЖАЙШЕЕ вхождение (питфол 1133), а не start_date
            days = set(rec.get("days") or [])
            if not found:
                r["problems"].append("нет печатаемой даты")
            elif days and not (days & {wd for _, wd in found}):
                r["problems"].append(f"дата вне дней серии {sorted(days)}")
        elif d and d not in txt:
            r["problems"].append(f"нет англ. даты «{d}»")
        if r["cyr_all"] > 0.25:
            r["problems"].append(f"русский текст {r['cyr_all']:.0%}")
        return r

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=12) as ex:
        rows = list(ex.map(check, sample))
    dt = time.time() - t0

    print(f"D) проверено {len(rows)} за {dt:.0f} с; сетевых ошибок "
          f"{sum(1 for r in rows if r['status'] == 0)}")
    langs = {}
    for r in rows:
        langs[r.get("lang")] = langs.get(r.get("lang"), 0) + 1
    print(f"   lang: {langs}")
    cyrs = [r.get("cyr_all", 0) for r in rows if r["status"] == 200]
    if cyrs:
        cyrs.sort()
        print(f"   кириллица в тексте: медиана {cyrs[len(cyrs)//2]:.2f}, "
              f"макс {cyrs[-1]:.2f}, страниц >5% — {sum(1 for x in cyrs if x > 0.05)}")
    lens = sorted(r.get("len", 0) for r in rows if r["status"] == 200)
    if lens:
        print(f"   длина текста: min {lens[0]} / медиана {lens[len(lens)//2]} / max {lens[-1]}")

    bad = [r for r in rows if r["problems"]]
    print(f"E) дефектов: {len(bad)} из {len(rows)}")
    for r in bad:
        print(f"   {r['id']} {r['url']} -> {'; '.join(r['problems'])}")
    return 0 if not bad else 0


if __name__ == "__main__":
    sys.exit(main())
