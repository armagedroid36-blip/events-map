#!/usr/bin/env python3
"""dot-1140: краулер вглубь по детальным страницам событий (бюджет 200).

Класс: детальная страница из sitemap обязана отдавать 200, иметь H1 и
непустой текст; тонкий/пустой текст у живой страницы = страница-пустышка,
которую поисковик видит, а посетитель — нет.

0 запросов к базе: sitemap.xml + HTML. Сравнение с карточкой НЕ делается
(языковые версии печатают разные названия/даты — этот класс мерил сенсор 1139
по RU-страницам); здесь только инварианты самой страницы, RU и EN вместе.

Секции:
  A) контроль сенсора (CASES)
  B) инвентарь sitemap (event RU/EN)
  C) выборка 200 URL (seed 1140, равномерно RU+EN)
  D) замер: статус, H1, длина видимого текста, плашка «Event has ended»
  E) сводка: дефекты, распределение

Запуск: python scripts/dot-1140-deep-crawl-probe.py
"""
import random
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
SEED = 1140
SAMPLE = 200
UA = ("Mozilla/5.0 (Linux; Android 13; SM-A525F) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36")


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


def is_past(html):
    return bool(re.search(r"Event has ended|Событие прошло|уже прошло", html, re.I))


def fetch(url, tries=2):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA, "Accept-Language": "ru,en;q=0.8"})
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.0 + i)
    return 0, str(last)


CASES = [
    ("visible", visible_text("<style>x{}</style><p>Привет&nbsp;мир</p>"), "Привет мир"),
    ("h1 extract", h1_of("<div><h1 class='a'>Заголовок <b>тест</b></h1></div>"), "Заголовок тест"),
    ("h1 нет", h1_of("<div>без заголовка</div>"), None),
    ("h1 en", h1_of("<h1>Christmas Concert</h1>"), "Christmas Concert"),
    ("past ru", is_past("<div>Событие прошло</div>"), True),
    ("past en", is_past("<div>Event has ended</div>"), True),
    ("past нет", is_past("<div>3 декабря 2026</div>"), False),
    ("visible script", visible_text("<script>var a='<h1>x</h1>'</script><p>Т</p>"), "Т"),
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
    if not control():
        print("сенсор неисправен — замер не считается")
        return 2
    epoch = int(time.time())
    st, sm = fetch(f"{BASE}/sitemap.xml?v={epoch}")
    if st != 200:
        print(f"sitemap не прочитан: {st}")
        return 1
    locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)
    ev = [u for u in locs if re.search(r"/event/[0-9a-f-]{36}/", u)]
    ru = [u for u in ev if "/en/event/" not in u]
    en = [u for u in ev if "/en/event/" in u]
    print(f"B) sitemap: {len(locs)} URL, event {len(ev)} (RU {len(ru)} / EN {len(en)})")
    if not ev:
        print("нет event-URL")
        return 1

    rnd = random.Random(SEED)
    half = SAMPLE // 2
    sample = rnd.sample(ru, min(half, len(ru))) + rnd.sample(en, min(half, len(en)))
    rnd.shuffle(sample)
    print(f"C) выборка {len(sample)} страниц (seed {SEED}, RU {len(sample) - sum(1 for u in sample if '/en/event/' in u)} / EN {sum(1 for u in sample if '/en/event/' in u)})")

    def check(url):
        st, html = fetch(url)
        row = {"url": url, "status": st, "problems": []}
        if st != 200:
            row["problems"].append(f"статус {st}")
            return row
        txt = visible_text(html)
        h1 = h1_of(html)
        row["h1"] = h1
        row["len"] = len(txt)
        row["past"] = is_past(html)
        if not h1:
            row["problems"].append("нет H1")
        if len(txt) < 300:
            row["problems"].append(f"тонкий текст {len(txt)}")
        return row

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=16) as ex:
        rows = list(ex.map(check, sample))
    dt = time.time() - t0

    net = sum(1 for r in rows if r["status"] == 0)
    bad = [r for r in rows if r["problems"]]
    past = sum(1 for r in rows if r.get("past"))
    print(f"D) проверено {len(rows)} за {dt:.0f} с; сетевых ошибок {net}; "
          f"в режиме «прошло» {past}, живых {len(rows) - net - past}")
    print(f"E) дефектов: {len(bad)} из {len(rows)}")
    for r in bad[:25]:
        print(f"  - {r['problems']} :: {r['url']}")
    lens = sorted(r.get("len", 0) for r in rows if r["status"] == 200)
    if lens:
        print(f"   длина текста: min {lens[0]}, медиана {lens[len(lens)//2]}, max {lens[-1]}")
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
