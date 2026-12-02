#!/usr/bin/env python3
"""Зонд источника событий Вьетнама ticketbox.vn (офлайн от базы, 0 запросов к Supabase).

Зачем: после 03.12 размеченная TG-афиша Вьетнама кончается, машинного источника нет
(1199: danang365 tribe API -> total=0; ticketbox.vn -- SPA без публичного API).
Этот зонд добивает ticketbox дешёвым путём, без браузера:
  1) HTML главной -> есть ли SSR-данные (__NEXT_DATA__.props.pageProps);
  2) buildId -> Next.js data-route /_next/data/<buildId>/<path>.json (иногда отдаёт SSR-JSON);
  3) hosts из HTML/чанка -> есть ли отдельный API-хост;
  4) вердикт: FEED | EMPTY_PROPS | BLOCKED.

Прокси не обязателен (ticketbox.vn с RU-IP отвечает напрямую), но если задан
TB_PROXY=http://127.0.0.1:10809 — используется.
"""
import json
import os
import re
import sys
import urllib.request

BASE = "https://ticketbox.vn"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36"
PROXY = os.environ.get("TB_PROXY", "")


def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,*/*"})
    if PROXY:
        op = urllib.request.build_opener(urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
    else:
        op = urllib.request.build_opener()
    try:
        with op.open(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        return 0, f"{type(e).__name__}: {e}"


def main():
    st, html = get(BASE + "/")
    print(f"home: {st} {len(html)} b")
    if st != 200:
        print("ВЕРДИКТ: BLOCKED (главная не читается)")
        return 2

    m = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.S)
    if not m:
        print("ВЕРДИКТ: нет __NEXT_DATA__ -> не Next.js, нужен другой путь")
        return 3
    data = json.loads(m.group(1))
    build = data.get("buildId")
    props = (data.get("props") or {}).get("pageProps") or {}
    print(f"buildId: {build}; page: {data.get('page')}; pageProps keys: {sorted(props)[:10]}")

    for path in ("index", "events", "en/events", "su-kien"):
        st2, body = get(f"{BASE}/_next/data/{build}/{path}.json")
        ok = st2 == 200 and '"pageProps"' in body and len(body) > 200
        print(f"data-route /{path}.json -> {st2} {len(body)} b{'  <-- FEED?' if ok else ''}")

    hosts = sorted(set(re.findall(r"https://([a-z0-9.-]+\.(?:vn|com|io|net))", html)))
    print("hosts:", ", ".join(hosts[:12]))

    if props:
        print("ВЕРДИКТ: FEED (в pageProps есть данные)")
        return 0
    print("ВЕРДИКТ: EMPTY_PROPS (SSR-данных нет; список тянется XHR -> нужен перехват в headless)")
    return 1


if __name__ == "__main__":
    sys.exit(main())
