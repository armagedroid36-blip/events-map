#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сенсор 1235: soft-404 на проде mypins.site (0 запросов к базе).

Проверяет, что НЕСУЩЕСТВУЮЩИЕ адреса отдают честный 404, а не 200 с оболочкой SPA
(soft 404 — индексируемая пустая страница, вред для SEO).

Классы:
  OK_404     — статус 404 (правильно)
  SOFT_404   — 200/304, при этом ни noindex, ни canonical, ни текста события
  ALIAS_200  — 200, но страница noindex или canonical ведёт на другой адрес (консолидация)
  ERROR      — сеть/таймаут
CONTROL=1 — добавляет заведомо живой URL; он обязан попасть в OK_LIVE, иначе сенсор слепой.
"""
import os
import sys
import urllib.request
import urllib.error

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")

DEAD = [
    "/event/00000000-0000-4000-8000-000000000000/",      # uuid-формат, которого нет
    "/event/nonexistent-event-slug-12345/",
    "/event/ffffffff-zzzz-not-an-event/",
    "/bali/no-such-category-xyz/",
    "/no-such-city-xyz/",
    "/no-such-city-xyz/concert/",
    "/en/no-such-city-xyz/",
    "/org/00000000-0000-4000-8000-000000000000/",
    "/event/",
    "/category/nonexistent-xyz/",
]
LIVE = ["/", "/bali/"]


def fetch(path):
    url = BASE + path
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "ru,en;q=0.8",
    })
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            body = r.read().decode("utf-8", "replace")
            return r.status, body
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, body
    except Exception as e:
        return 0, "ERR:%s" % e


def classify(status, body):
    low = body.lower()
    has_noindex = "noindex" in low
    canon = ""
    i = low.find('rel="canonical"')
    if i > 0:
        seg = body[max(0, i - 300):i + 300]
        j = seg.find('href="')
        if j >= 0:
            canon = seg[j + 6:seg.find('"', j + 6)]
    if status == 404:
        return "OK_404", canon
    if status == 0:
        return "ERROR", canon
    if status in (200, 304):
        if has_noindex:
            return "ALIAS_200", canon
        return "SOFT_404", canon
    if 300 <= status < 400:
        return "REDIRECT", canon
    return "OTHER_%s" % status, canon


def main():
    ctl = os.environ.get("CONTROL") == "1"
    items = list(DEAD)
    if ctl:
        items = LIVE[:1] + items  # живой URL в НАЧАЛО, чтобы не потерялся в выборке
    counts = {}
    print("URL | статус | класс | canonical")
    for path in items:
        status, body = fetch(path)
        global path_norm
        path_norm = path.rstrip("/")
        cls, canon = classify(status, body)
        # живой контрольный адрес: 200 и не noindex => OK_LIVE
        if ctl and path in LIVE:
            cls = "OK_LIVE" if status == 200 and "noindex" not in body.lower() else "CTRL_FAIL"
        counts[cls] = counts.get(cls, 0) + 1
        print("%s | %s | %s | %s" % (path, status, cls, (canon or "-")[:70]))
    print()
    print("ИТОГ:", ", ".join("%s=%d" % (k, v) for k, v in sorted(counts.items())))
    bad = counts.get("SOFT_404", 0)
    if ctl and counts.get("OK_LIVE", 0) != 1:
        print("КОНТРОЛЬ ПРОВАЛЕН: живой URL не распознан — сенсор слепой")
        return 4
    if ctl and counts.get("CTRL_FAIL"):
        print("КОНТРОЛЬ ПРОВАЛЕН: живой URL не 200/noindex")
        return 4
    if bad:
        print("ВЕРДИКТ: SOFT-404 %d — несуществующие адреса отдают 200, нужна правка." % bad)
        return 3
    print("ВЕРДИКТ: soft-404 0 — несуществующие адреса отдают честный 404.")
    return 0


path_norm = ""
if __name__ == "__main__":
    sys.exit(main())
