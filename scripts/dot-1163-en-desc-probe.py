#!/usr/bin/env python3
"""dot-1163: EN meta description / og:description детальных страниц событий.

0 запросов к базе: только прод (sitemap + HTML). Вопрос: описание для поиска на EN-страницах
осмысленное и английское, или кириллица/пустота/дубли/мусор из карточки.
"""
import html
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")


def get(url, tries=3):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                       "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception:
            time.sleep(1.5)
    return 0, ""


def norm(s):
    return re.sub(r"\s+", " ", html.unescape(s or "")).strip()


def cyr_ratio(t):
    letters = [c for c in t if c.isalpha()]
    if not letters:
        return 0.0
    return sum(1 for c in letters if "\u0400" <= c <= "\u04ff") / len(letters)


def meta(page, name):
    p = re.search(
        r'<meta[^>]+(?:name|property)=["\']' + re.escape(name) + r'["\'][^>]+content=["\']([^"\']*)["\']',
        page, re.I)
    if not p:
        p = re.search(
            r'<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:name|property)=["\']' + re.escape(name) + r'["\']',
            page, re.I)
    return norm(p.group(1)) if p else ""


def inspect(desc, og, title, city):
    """Список причин, почему описание негодное. Чистая функция — проверяется контролем."""
    r = []
    if not desc:
        r.append("нет meta description")
        return r
    if "undefined" in desc.lower() or "null" in desc.lower().split() or "nan" == desc.lower():
        r.append("мусор из данных (undefined/null)")
    if "<" in desc or ">" in desc:
        r.append("незакрытый HTML в описании")
    if "&amp;" in desc or "&lt;" in desc:
        r.append("двойное экранирование сущностей")
    if cyr_ratio(desc) > 0.05:
        r.append(f"кириллица на EN-странице ({cyr_ratio(desc):.2f})")
    n = len(desc)
    if n < 80:
        r.append(f"слишком короткое ({n})")
    elif n > 170:
        r.append(f"слишком длинное ({n})")
    if title and desc.lower() == title.lower():
        r.append("описание = title")
    if og and og != desc:
        r.append("og:description != meta description")
    return r


CASES = [
    ("good", "Jazz sextet live at Ubud Palace, Gianyar, Bali on 12 December 2026, "
             "starts at 19:30. Tickets at the door, seats limited.", False),
    ("cyr", "Концерт джаза в Убуде, Бали, 12 декабря 2026 года, начало в 19:30. "
            "Билеты на входе, мест немного но хватит всем желающим прийти.", True),
    ("empty", "", True),
    ("unnull", "undefined", True),
    ("short", "Concert in Ubud on 12 December 2026.", True),
    ("html", "Jazz night in Ubud on 12 December 2026 at the palace, doors open at "
             "19:00 and the <b>show</b> begins half an hour later, tickets at entrance.", True),
    ("same-as-title", "Jazz Night at Ubud Palace December 2026", True),  # сравнение с title ниже
]


def run_cases():
    ok = 0
    fixes = [
        ("good", CASES[0][1], "", "Jazz Night at Ubud Palace", False),
        ("cyr", CASES[1][1], "", "Jazz Night", True),
        ("empty", "", "", "Jazz Night", True),
        ("unnull", "undefined", "", "Jazz Night", True),
        ("short", CASES[4][1], "", "Jazz Night", True),
        ("html", CASES[5][1], "", "Jazz Night", True),
        ("same-as-title", "Jazz Night at Ubud Palace December 2026", "",
         "Jazz Night at Ubud Palace December 2026", True),
    ]
    for name, desc, og, title, expect_bad in fixes:
        bad = bool(inspect(desc, og, title, ""))
        if bad == expect_bad:
            ok += 1
        else:
            print("  КОНТРОЛЬ ПРОВАЛ:", name, "bad =", bad, "ожидалось", expect_bad)
    print(f"КОНТРОЛЬ СЕНСОРА: {ok}/{len(fixes)}")
    return ok == len(fixes)


def main():
    seed = 1163
    random.seed(seed)
    if not run_cases():
        sys.exit(1)

    st, sm = get(f"{BASE}/sitemap.xml")
    if st != 200:
        print("sitemap недоступен:", st)
        sys.exit(1)
    urls = re.findall(r"<loc>([^<]+)</loc>", sm)
    en_ev = [u for u in urls if "/en/event/" in u]
    ru_ev = [u for u in urls if "/event/" in u and "/en/event/" not in u]
    print(f"sitemap: {len(urls)} URL, EN-событий {len(en_ev)}, RU-событий {len(ru_ev)}")

    n = int(os.environ.get("SAMPLE", "180"))
    sample = random.sample(en_ev, min(n, len(en_ev)))

    def one(u):
        st, page = get(u)
        if st != 200 or not page:
            return u, st, None
        t = re.search(r"<title>(.*?)</title>", page, re.S)
        title = norm(t.group(1)) if t else ""
        return u, st, (meta(page, "description"), meta(page, "og:description"), title)

    t0 = time.time()
    rows = []
    with ThreadPoolExecutor(max_workers=24) as ex:
        for u, st, got in ex.map(one, sample):
            rows.append((u, st, got))
    print(f"прочитано {len(rows)} страниц за {time.time()-t0:.0f} с")

    bad_status = [u for u, st, got in rows if st != 200 or got is None]
    ok_rows = [(u, got) for u, st, got in rows if st == 200 and got]
    descs = {}
    defects = []
    lens = []
    for u, (desc, og, title) in ok_rows:
        if desc:
            lens.append(len(desc))
        descs.setdefault(desc, []).append(u)
        reasons = inspect(desc, og, title, "")
        if reasons:
            defects.append((u, desc, reasons))

    dupes = {d: us for d, us in descs.items() if d and len(us) > 1}
    if lens:
        lens.sort()
        print(f"длина описания: min {lens[0]} медиана {lens[len(lens)//2]} max {lens[-1]}")
    print(f"непустых описаний {len(lens)}/{len(ok_rows)}, уникальных {len([d for d in descs if d])}")
    print(f"дублей описания между страницами: {len(dupes)}")
    for d, us in list(dupes.items())[:5]:
        print(f"  ×{len(us)} «{d[:80]}» -> {us[0]}")
    print(f"дефектов (по сенсору): {len(defects)}")
    for u, desc, reasons in defects[:12]:
        print(f"  {u}\n    desc=«{desc[:110]}»\n    {reasons}")
    if bad_status:
        print(f"не прочитано (не-200): {len(bad_status)}")
    print("ИТОГ:", "дефектов 0" if not defects and not dupes else "есть находки")
    sys.exit(0)


if __name__ == "__main__":
    main()
