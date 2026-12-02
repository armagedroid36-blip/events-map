#!/usr/bin/env python3
"""Сенсор 1218: EN-версии страниц событий (0 запросов к базе).

Что меряет:
  A) паритет sitemap RU/EN по id события (расхождение должно объясняться
     карточками без title_en, у которых EN-страницы нет по дизайну);
  B) кириллицу в тексте EN-страницы (RU-контент на /en/ = дефект показа);
  C) self-canonical и наличие x-default на EN-странице.

CONTROL=1 — портит одну страницу (подставляет кириллицу) и требует, чтобы
сенсор это поймал: «0 нарушений» без контроля ничего не значит.

Запуск: python scripts/dot-1218-en-page-probe.py [SAMPLE]
"""
import html
import json
import os
import random
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

SITE = "https://mypins.site"
ROOT = Path(__file__).resolve().parent.parent
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) hermes-dot-events/1.0"}
SAMPLE = int(sys.argv[1]) if len(sys.argv) > 1 else 12
CTL = os.environ.get("CONTROL") == "1"
SEED = 1218


def get(url, timeout=25):
    req = urllib.request.Request(url, headers=UA)
    return urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8", "ignore")


def ids(urls):
    return {u.split("/event/")[1].split("/")[0] for u in urls}


def main():
    sm = get(f"{SITE}/sitemap.xml")
    ru = set(re.findall(r"<loc>(https://mypins\.site/event/[^<]+)</loc>", sm))
    en = set(re.findall(r"<loc>(https://mypins\.site/en/event/[^<]+)</loc>", sm))
    if not ru or not en:
        print("СБОЙ ЗАМЕРА: sitemap без event-URL", len(ru), len(en))
        return 3

    # карточки без английского названия — EN-страницы у них нет по дизайну
    no_en_titles = set()
    snap = ROOT / "public" / "data" / "events.json"
    if snap.exists():
        cards = json.loads(snap.read_text(encoding="utf-8"))["cards"]
        no_en_titles = {c["id"] for c in cards if not (c.get("title_en") or "").strip()}

    ru_only = ids(ru) - ids(en)
    en_only = ids(en) - ids(ru)
    unexplained = ru_only - no_en_titles
    # RU-страница без EN-двойника законна, если она сама не объявляет en-hreflang
    # (архивные/одноязычные карточки): без пары поисковику нечего склеивать.
    still, explained_by_page = [], 0
    for i in unexplained:
        url = next(u for u in ru if f"/event/{i}/" in u)
        try:
            page = get(url)
        except Exception:  # noqa: BLE001
            still.append(i)
            continue
        if re.search(r'hreflang="en"', page):
            still.append(i)
        else:
            explained_by_page += 1
    unexplained = set(still)
    print(f"A) sitemap RU {len(ru)} / EN {len(en)}; ru-only {len(ru_only)}, en-only {len(en_only)}")
    print(f"   без title_en (объяснимо) {len(ru_only & no_en_titles)}; "
          f"одноязычная RU-страница {explained_by_page}; НЕОБЪЯСНИМО {len(unexplained)}")
    for i in sorted(unexplained)[:5]:
        print("   RU без EN:", i)

    random.seed(SEED)
    sample = random.sample(sorted(en), min(SAMPLE, len(en)))
    bad_cyr, bad_canon, bad_xdef, net = [], [], [], 0
    for url in sample:
        try:
            page = get(url)
        except Exception as e:  # noqa: BLE001
            net += 1
            print("   ERR", url, type(e).__name__)
            continue
        body = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", page, flags=re.S)
        text = html.unescape(re.sub(r"<[^>]+>", " ", body))
        if CTL and url == sample[0]:
            text += " контрольная кириллица" * 3
        cyr = len(re.findall(r"[а-яА-ЯёЁ]", text))
        if cyr > 40:
            bad_cyr.append((url, cyr))
        canon = re.search(r'<link rel="canonical" href="([^"]+)"', page)
        if not canon or canon.group(1).rstrip("/") != url.rstrip("/"):
            bad_canon.append((url, canon.group(1) if canon else None))
        if 'hreflang="x-default"' not in page:
            bad_xdef.append(url)

    print(f"B) EN-страниц проверено {len(sample) - net}, с кириллицей >40 симв. {len(bad_cyr)}")
    for u, n in bad_cyr[:5]:
        print("   КИРИЛЛИЦА", n, u)
    print(f"C) self-canonical нарушен {len(bad_canon)}, без x-default {len(bad_xdef)}")
    for u, c in bad_canon[:5]:
        print("   CANON", u, "->", c)

    fails = len(unexplained) + len(bad_cyr) + len(bad_canon) + len(bad_xdef)
    print("ИТОГ:", "нарушений 0" if fails == 0 else f"нарушений {fails}")
    if CTL:
        ok = len(bad_cyr) >= 1
        print("КОНТРОЛЬ:", "PASS" if ok else "FAIL (сенсор слеп)")
        return 0 if ok else 2
    return 0 if fails == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
