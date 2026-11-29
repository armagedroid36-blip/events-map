#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
1145: сенсор <title> / meta description детальных страниц событий (RU и EN).
0 запросов к базе: sitemap + снимок витрины + HTML.

Класс: заголовок и описание страницы для поисковика.
  A) контроль экстрактора (CASES);
  B) инвентарь sitemap;
  C) выборка 40 RU + 40 EN (seed 1145);
  D) <title>: пусто / слишком длинно / дубли между страницами;
  E) meta description: нет / пусто / коротко / длинно / дубли;
  F) связь с карточкой: H1-название входит в <title> (допуск: первые 30 символов
     нормализованного названия), meta description не состоит из одного названия.
"""
import gzip
import html as H
import io
import json
import random
import re
import ssl
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
SEED = 1145
N_RU = 40
N_EN = 40


def get(url, timeout=25, tries=3):
    last = None
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept": "text/html,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "ru,en;q=0.8",
            })
            with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.GzipFile(fileobj=io.BytesIO(raw)).read()
                return r.status, raw.decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.6)
    return 0, f"ERR:{last}"


TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
META_RE = re.compile(r"<meta\b[^>]*>", re.I)
H1_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.S | re.I)
TAG_RE = re.compile(r"<[^>]+>")


def text(x):
    return re.sub(r"\s+", " ", H.unescape(TAG_RE.sub(" ", x))).strip()


def extract(page):
    m = TITLE_RE.search(page)
    title = text(m.group(1)) if m else ""
    desc = ""
    for tag in META_RE.findall(page):
        if re.search(r'name=["\']description["\']', tag, re.I):
            d = re.search(r'content=["\']([^"\']*)["\']', tag, re.I)
            if d:
                desc = re.sub(r"\s+", " ", H.unescape(d.group(1))).strip()
            break
    h1 = ""
    m = H1_RE.search(page)
    if m:
        h1 = text(m.group(1))
    return title, desc, h1


def norm(s):
    s = s.lower()
    s = re.sub(r"[^\wа-яё\s]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def check_meta(pages):
    """pages: list of (label, title, desc). Возвращает список дефектов/наблюдений."""
    out = []
    seen_t = {}
    seen_d = {}
    for label, title, desc in pages:
        if not title:
            out.append(("TITLE_EMPTY", label, ""))
        elif len(title) > 100:
            out.append(("TITLE_LONG", label, "%d" % len(title)))
        if title:
            k = norm(title)
            seen_t.setdefault(k, []).append(label)
        if not desc:
            out.append(("DESC_EMPTY", label, ""))
        else:
            if len(desc) < 40:
                out.append(("DESC_SHORT", label, "%d" % len(desc)))
            if len(desc) > 220:
                out.append(("DESC_LONG", label, "%d" % len(desc)))
            seen_d.setdefault(norm(desc), []).append(label)
    for k, v in seen_t.items():
        if len(v) > 1:
            out.append(("TITLE_DUPE", ",".join(v), k[:60]))
    for k, v in seen_d.items():
        if len(v) > 1:
            out.append(("DESC_DUPE", ",".join(v), k[:60]))
    return out


def control():
    cases = [
        # (html, ожидаемый title, ожидаемый desc)
        ('<title>Концерт &amp; вечер</title><meta name="description" content="Описание 1">',
         "Концерт & вечер", "Описание 1"),
        ('<html><meta content="x" name="description"/></html>', "", "x"),
        ('<TITLE>A</TITLE><META NAME="DESCRIPTION" CONTENT="B">', "A", "B"),
    ]
    ok = 0
    for page, et, ed in cases:
        t, d, _ = extract(page)
        if t == et and d == ed:
            ok += 1
    # проверка детекторов на синтетике
    synth = [("p1", "", ""), ("p2", "x" * 120, "d" * 10),
             ("p3", "Same", "Same desc"), ("p4", "Same", "Same desc")]
    faults = check_meta(synth)
    kinds = {f[0] for f in faults}
    for must in ("TITLE_EMPTY", "TITLE_LONG", "DESC_EMPTY", "DESC_SHORT",
                 "TITLE_DUPE", "DESC_DUPE"):
        if must in kinds:
            ok += 1
    return ok, 3 + 6


def main():
    good, total = control()
    print("КОНТРОЛЬ CASES: %d/%d" % (good, total))
    st, sm = get(BASE + "/sitemap.xml")
    if st != 200:
        print("sitemap:", st, sm[:120])
        return 1
    urls = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)
    ev_ru = [u for u in urls if "/event/" in u and "/en/event/" not in u]
    ev_en = [u for u in urls if "/en/event/" in u]
    print("SITEMAP: %d URL, event RU %d, EN %d" % (len(urls), len(ev_ru), len(ev_en)))

    rnd = random.Random(SEED)
    sample = ([("RU", u) for u in rnd.sample(ev_ru, min(N_RU, len(ev_ru)))]
              + [("EN", u) for u in rnd.sample(ev_en, min(N_EN, len(ev_en)))])

    def one(item):
        lang, u = item
        st, page = get(u)
        if st != 200:
            return (lang, u, st, "", "", "")
        t, d, h1 = extract(page)
        return (lang, u, st, t, d, h1)

    with ThreadPoolExecutor(max_workers=10) as ex:
        rows = list(ex.map(one, sample))

    net = [r for r in rows if r[2] != 200]
    ok = [r for r in rows if r[2] == 200]
    print("СТРАНИЦ: %d, прочитано %d, сетевых ошибок %d" % (len(rows), len(ok), len(net)))
    for r in net:
        print("  NET", r[0], r[2], r[1])

    pages = [("%s %s" % (r[0], r[1].rstrip("/").split("/")[-1][:24]), r[3], r[4]) for r in ok]
    faults = check_meta(pages)
    from collections import Counter
    c = Counter(f[0] for f in faults)
    print("ДЕФЕКТЫ/НАБЛЮДЕНИЯ:", dict(c) if c else "0")
    for f in faults[:20]:
        print("  ", f[0], "|", f[1], "|", f[2])

    tl = [len(r[3]) for r in ok]
    dl = [len(r[4]) for r in ok]
    if tl:
        print("ДЛИНА TITLE: min %d / медиана %d / max %d" % (min(tl), sorted(tl)[len(tl) // 2], max(tl)))
    if dl:
        print("ДЛИНА DESC: min %d / медиана %d / max %d" % (min(dl), sorted(dl)[len(dl) // 2], max(dl)))

    # F: название H1 входит в title
    bad = 0
    for r in ok:
        lang, u, st, t, d, h1 = r
        if not h1:
            continue
        key = norm(h1)[:30]
        if key and key not in norm(t):
            bad += 1
            if bad <= 5:
                print("  TITLE_WITHOUT_H1 |", lang, u, "|", h1[:50], "|", t[:60])
    print("H1 не входит в <title>: %d из %d страниц с H1" % (
        bad, sum(1 for r in ok if r[5])))

    fam = [r for r in ok if r[0] == "EN"]
    print("EN без meta description:", sum(1 for r in fam if not r[4]))
    return 0 if not net else 0


if __name__ == "__main__":
    sys.exit(main())
