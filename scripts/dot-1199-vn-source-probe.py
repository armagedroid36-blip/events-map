#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""dot-1199: разведка альтернативных источников событий Вьетнама (Дананг/Нячанг).

Зачем: горизонт размеченной афиши Вьетнама кончается 03.12 (TG-каналы пишут
на ~месяц вперёд), карта после этой даты останется на бессрочных шоу. Нужен
машинно-читаемый источник. Этот зонд проверяет кандидатов БЕЗ базы (402 не
мешает) и печатает вердикт по каждому: живой контракт / сколько событий /
есть ли дата-время-площадка-координаты.

Проверено 01.12.2026:
  danang365.com  — WordPress + The Events Calendar REST API: контракт живой
                   (200, JSON), но опубликованных событий 0 -> источника нет.
  ticketbox.vn   — Next.js SPA: SSR-страница без ссылок на события,
                   /events -> 404, api.ticketbox.vn отвечает, но публичных
                   путей не найдено -> нужен перехват XHR (отдельный фронт).

Запуск:  python scripts/dot-1199-vn-source-probe.py [--proxy http://127.0.0.1:10809]
Выход:   0 — хотя бы один кандидат дал события; 2 — ни один.
"""
import argparse
import json
import ssl
import sys
import urllib.parse
import urllib.request

UA = "hermes-dot-events/1.0"
CANDIDATES = [
    ("danang365 (The Events Calendar REST)",
     "https://danang365.com/wp-json/tribe/events/v1/events"
     "?per_page=50&start_date=2026-11-01&end_date=2027-06-01"),
    ("danang365 (wp posts, для контроля что сайт жив)",
     "https://danang365.com/wp-json/wp/v2/posts?per_page=1"),
    ("ticketbox.vn (главная, SSR)",
     "https://ticketbox.vn/"),
    ("ticketbox.vn/events",
     "https://ticketbox.vn/events"),
    ("api.ticketbox.vn (проба корня API)",
     "https://api.ticketbox.vn/v1/events?limit=5"),
]


def fetch(url, proxy, timeout=20):
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    handlers.append(urllib.request.HTTPSHandler(context=ctx))
    op = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with op.open(req, timeout=timeout) as r:
            return r.status, r.read(), r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:400], e.headers.get("Content-Type", "")
    except Exception as e:  # таймаут/DNS/обрыв — это тоже вердикт
        return 0, str(e).encode(), ""


def judge_events(body):
    """Сколько событий и полны ли поля (дата/площадка/координаты)."""
    try:
        d = json.loads(body.decode("utf-8", "ignore"))
    except Exception:
        return None
    ev = d.get("events") if isinstance(d, dict) else None
    if ev is None:
        return None
    full = 0
    for e in ev:
        v = e.get("venue") or {}
        if e.get("start_date") and (v.get("venue") or v.get("address")) and v.get("geo_lat"):
            full += 1
    return {"total": d.get("total"), "got": len(ev), "full_fields": full}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--proxy", default="http://127.0.0.1:10809")
    a = ap.parse_args()

    works = 0
    for name, url in CANDIDATES:
        code, body, ctype = fetch(url, a.proxy)
        note = ""
        if "json" in ctype:
            info = judge_events(body)
            if info:
                note = "events total=%s got=%s c_полями=%s" % (
                    info["total"], info["got"], info["full_fields"])
                if info["got"]:
                    works += 1
            elif body[:1] in (b"[", b"{"):
                note = "JSON без поля events (не лента событий)"
        elif code == 200:
            note = "HTML %d б" % len(body)
        else:
            note = (body[:60].decode("utf-8", "ignore").replace("\n", " ")).strip()
        print("%-46s %3s  %s" % (name[:46], code, note))

    print("ИТОГ: кандидатов с событиями %d из %d" % (works, len(CANDIDATES)))
    return 0 if works else 2


if __name__ == "__main__":
    sys.exit(main())
