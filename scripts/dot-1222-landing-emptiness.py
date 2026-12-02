#!/usr/bin/env python
"""Сенсор: пустые посадочные город/категория на проде.

0 запросов к базе: берёт sitemap прода, оставляет посадочные (не /event/, не /en/,
не /blog/), читает каждую страницу и считает ссылки на карточки событий.

Класс дефекта (скилл, раздел «Гейт sitemap не сжимается»): посадочная со
self-canonical, нулём ссылок на события и без noindex = индексируемая пустая
страница. Дата-посадочные (/today/, /this-week/) считаются тем же правилом:
пустая «сегодня» — законное состояние, поэтому печатаются отдельной группой.

Запуск: python scripts/dot-1222-landing-emptiness.py [--sample N] [--ctl]
  --sample N  ограничить число посадочных (по умолчанию все)
  --ctl       контроль: страница /about/ обязана попасть в «пустые»
Выход: 0 — дефектов нет, 2 — есть пустые индексируемые не-дата посадочные,
       3 — сбой замера (sitemap не прочитан или 0 посадочных).
"""
import concurrent.futures as cf
import random
import re
import sys
import urllib.request

SITE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                   "AppleWebKit/537.36 Chrome/131 Safari/537.36"}
DATE_SEGMENTS = {"today", "this-week", "tomorrow"}
# страницы, у которых по построению нет карточек событий
STATIC_PAGES = {"/about/", "/for-organizers/", "/blog/"}

EVENT_LINK_RE = re.compile(r"/event/[0-9a-f]{8}-[0-9a-f-]{27}/")


def fetch(u, timeout=30):
    with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=timeout) as f:
        return f.read().decode("utf-8", "ignore")


def sitemap_landings():
    xml = fetch(SITE + "/sitemap.xml", timeout=45)
    urls = re.findall(r"<loc>([^<]+)</loc>", xml)
    out = []
    for u in urls:
        if "/event/" in u or "/en/" in u or "/blog/" in u:
            continue
        path = u.replace(SITE, "")
        if path == "/" or path.count("/") < 3:
            continue  # корень и страницы городов/стран — не посадочные «город/категория»
        out.append(u)
    return out


def check(u):
    try:
        html = fetch(u)
    except Exception as e:  # noqa: BLE001
        return {"url": u, "error": getattr(e, "code", 0) or type(e).__name__}
    links = len(set(EVENT_LINK_RE.findall(html)))
    noindex = "noindex" in html.lower()
    m = re.search(r'<link rel="canonical" href="([^"]+)"', html)
    canon = m.group(1) if m else ""
    path = u.replace(SITE, "")
    return {
        "url": u,
        "links": links,
        "noindex": noindex,
        "self": canon.rstrip("/") == u.rstrip("/"),
        "date": path.strip("/").split("/")[-1] in DATE_SEGMENTS,
        "static": path in STATIC_PAGES or path.startswith("/org/"),
    }


def main():
    args = sys.argv[1:]
    ctl = "--ctl" in args
    sample = None
    if "--sample" in args:
        sample = int(args[args.index("--sample") + 1])
    landings = sitemap_landings()
    if not landings:
        print("СБОЙ ЗАМЕРА: sitemap не дал ни одной посадочной")
        return 3
    if sample:
        random.seed(1222)
        landings = random.sample(landings, min(sample, len(landings)))
    if ctl and SITE + "/about/" not in landings:
        landings.append(SITE + "/about/")  # заведомо пустая страница для контроля
    with cf.ThreadPoolExecutor(8) as ex:
        res = list(ex.map(check, landings))
    errs = [r for r in res if "error" in r]
    ok = [r for r in res if "error" not in r]
    empty = [r for r in ok if r["links"] == 0]
    defect = [r for r in empty if not r["noindex"] and r["self"]
              and not r["date"] and not r["static"]]
    print(f"посадочных проверено: {len(res)} (ошибок {len(errs)})")
    print(f"с ссылками на события: {len(ok) - len(empty)}, пустых: {len(empty)}")
    for r in empty:
        kind = ("дата" if r["date"] else "статическая" if r["static"] else "КАТЕГОРИЯ/ГОРОД")
        print(f"  пусто [{kind}] {r['url'].replace(SITE, '')} "
              f"noindex={r['noindex']} self={r['self']}")
    print(f"ДЕФЕКТОВ (пустая индексируемая посадочная): {len(defect)}")
    if ctl:
        seen = any(r["url"].endswith("/about/") for r in empty)
        print("КОНТРОЛЬ:", "PASS" if seen else "FAIL (страница /about/ не распознана как пустая)")
        if not seen:
            return 3
    if errs:
        print("сетевые ошибки:", ", ".join(sorted({str(r["error"]) for r in errs})))
    return 2 if defect else 0


if __name__ == "__main__":
    sys.exit(main())
