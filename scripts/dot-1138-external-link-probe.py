#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Сенсор 1138: ВНЕШНИЕ исходящие ссылки витрины mypins.site (0 запросов к базе).

Зачем: сенсоры 1134-1137 мерили только внутренний граф ссылок и SEO-разметку.
Класс «ссылка карточки на сайт источника / билеты / соцсеть мертва» не измерялся.

Что делает:
  A. контроль CASES (классификатор статуса + нормализация URL) — без контроля "0 битых" не результат;
  B. берёт sitemap.xml -> выборка N event-URL (seed) + витринные страницы;
  C. из HTML вытаскивает внешние http(s)-ссылки (без ассетов), дедуп по нормализованному URL,
     запоминает страницу-источник;
  D. проверяет GET (follow redirects) через прокси 10809, браузерный UA, 14 потоков;
  E. печатает BROKEN (4xx/5xx не анти-бот), ANTIBOT (403/429/999/400 у соцсетей/CDN), NET (0/таймаут).

Питфолы, пойманные раньше: HEAD/-I на этом хосте бесполезен (405), #фрагмент в пути даёт ложное 404
=> глушим фрагмент, GET, хост к нижнему регистру. facebook/instagram blanket-блокируют автоматику (400/403/999)
=> это ANTIBOT, а не мёртвая ссылка. Cloudflare-хосты плавают 202/403 => ANTIBOT.
"""
import json
import random
import re
import socket
import sys
import time
import urllib.error
import urllib.request
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed

SITE = "https://mypins.site"
PROXY = "http://127.0.0.1:10809"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
TIMEOUT = 15
THREADS = 14
SEED = 1138
N_EVENT_PAGES = 40
ASSET_EXT = (".css", ".js", ".mjs", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
             ".ico", ".woff", ".woff2", ".ttf", ".otf", ".json", ".xml", ".txt",
             ".mp4", ".webm", ".pdf", ".zip")
ANTIBOT_HOSTS = ("facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com",
                 "tiktok.com", "linkedin.com", "youtube.com", "wa.me", "whatsapp.com",
                 "telegram.org", "t.me", "google.com", "goo.gl", "cloudflare.com")


# ---------- нормализация и классификация (то, что проверяет контроль) ----------
def normalize(url: str) -> str:
    u = url.strip()
    u = u.split("#", 1)[0]
    p = urllib.parse.urlsplit(u)
    host = (p.hostname or "").lower()
    if not host:
        return ""
    path = p.path or "/"
    q = ("?" + p.query) if p.query else ""
    return f"{p.scheme or 'https'}://{host}{path}{q}"


def is_asset(u: str) -> bool:
    p = urllib.parse.urlsplit(u)
    return p.path.lower().endswith(ASSET_EXT)


def is_external(u: str) -> bool:
    h = (urllib.parse.urlsplit(u).hostname or "").lower()
    return bool(h) and not h.endswith("mypins.site")


def classify(status: int, url: str, err: str = "") -> str:
    """OK / BROKEN / ANTIBOT / NET"""
    if err or status == 0:
        return "NET"
    h = (urllib.parse.urlsplit(url).hostname or "").lower()
    if status in (200, 201, 202, 203, 204, 206, 301, 302, 303, 307, 308):
        # редиректы уже развёрнуты urllib; если сюда попали — считаем живой
        return "OK"
    if any(h == a or h.endswith("." + a) for a in ANTIBOT_HOSTS):
        return "ANTIBOT"
    if status in (401, 403, 405, 429, 999):
        return "ANTIBOT"
    if 400 <= status < 600:
        return "BROKEN"
    return "ANTIBOT"


CASES = [
    # (url, status, err, ожидание)
    ("https://example.com/a#frag", 200, "", "OK"),
    ("https://example.com/gone", 404, "", "BROKEN"),
    ("https://example.com/err", 500, "", "BROKEN"),
    ("https://facebook.com/x", 400, "", "ANTIBOT"),
    ("https://www.instagram.com/x", 403, "", "ANTIBOT"),
    ("https://example.com/slow", 0, "timeout", "NET"),
    ("https://example.com/moved", 301, "", "OK"),
    ("https://t.me/chan", 999, "", "ANTIBOT"),
]


def run_cases():
    bad = []
    for url, st, err, exp in CASES:
        got = classify(st, url, err)
        if got != exp:
            bad.append(f"{url} -> {got}, ждали {exp}")
    # нормализация
    if normalize("https://A.com/p#x") != "https://a.com/p":
        bad.append("normalize: фрагмент/регистр")
    if not is_asset("https://a.com/x.webp?v=1"):
        bad.append("is_asset: webp с query")
    if is_external("https://mypins.site/event/x"):
        bad.append("is_external: свой хост")
    if not is_external("https://cyprusnow.app/e/1"):
        bad.append("is_external: чужой хост")
    print(f"A) КОНТРОЛЬ CASES: {len(CASES) + 4 - len(bad)}/{len(CASES) + 4}")
    for b in bad:
        print("   ПРОВАЛ:", b)
    return not bad


# ---------- сеть ----------
def fetch(url: str, timeout=TIMEOUT) -> str:
    op = urllib.request.build_opener(urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,*/*",
                                               "Accept-Language": "ru,en;q=0.8"})
    with op.open(req, timeout=timeout) as r:
        raw = r.read()
    return raw.decode("utf-8", "replace")


def check(url: str):
    try:
        op = urllib.request.build_opener(urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
        with op.open(req, timeout=TIMEOUT) as r:
            st = r.status
            r.read(1024)
        return url, st, ""
    except urllib.error.HTTPError as e:
        return url, e.code, ""
    except Exception as e:  # noqa: BLE001
        return url, 0, type(e).__name__


LINK_RE = re.compile(r'''href\s*=\s*["']([^"']+)["']''', re.I)
PRECONNECT_RE = re.compile(r'''<link[^>]*rel\s*=\s*["'](?:preconnect|dns-prefetch)["'][^>]*>''', re.I)


def extract_external(url: str):
    """-> (множество внешних ссылок, есть ли на странице путь к источнику/билетам)"""
    html = fetch(url)
    # preconnect/dns-prefetch — подсказка браузеру, а не ссылка страницы:
    # иначе корень API-хоста (supabase.co) попадает в «битые» (питфол 1138).
    html_wo = PRECONNECT_RE.sub("", html)
    out = set()
    for m in LINK_RE.finditer(html_wo):
        raw = m.group(1).strip()
        if raw.startswith(("//",)):
            raw = "https:" + raw
        if not raw.lower().startswith(("http://", "https://")):
            continue
        n = normalize(raw.replace("&amp;", "&"))
        if n and is_external(n) and not is_asset(n):
            out.add(n)
    src_link = bool(re.search(r'(?i)(источник|билет|купить|ticket|book now|купить билет)', html_wo)) and bool(out)
    return out, src_link


def main():
    t0 = time.time()
    ok_cases = run_cases()

    sm = fetch(f"{SITE}/sitemap.xml")
    urls = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)
    event_urls = [u for u in urls if re.search(r"/(en/)?event/", u)]
    city_urls = [u for u in urls if u.rstrip("/").count("/") == 3 and "/event/" not in u]
    random.seed(SEED)
    sample = random.sample(event_urls, min(N_EVENT_PAGES, len(event_urls)))
    seed_pages = [f"{SITE}/", f"{SITE}/bali/", f"{SITE}/cyprus/", f"{SITE}/da-nang/",
                  f"{SITE}/nha-trang/", f"{SITE}/en/bali/"]
    pages = seed_pages + sample
    print(f"B) sitemap: {len(urls)} URL, event {len(event_urls)}, витринных {len(city_urls)}; "
          f"к проверке страниц {len(pages)}")

    link_src = {}
    src_pages = []
    failed_pages = []
    with ThreadPoolExecutor(max_workers=THREADS) as ex:
        futs = {ex.submit(extract_external, p): p for p in pages}
        for f in as_completed(futs):
            p = futs[f]
            try:
                links, src = f.result()
                src_pages.append((p, src, len(links)))
                for l in links:
                    link_src.setdefault(l, p)
            except Exception as e:  # noqa: BLE001
                failed_pages.append((p, type(e).__name__))
    print(f"C) страниц прочитано {len(pages) - len(failed_pages)}/{len(pages)}, "
          f"уникальных внешних ссылок {len(link_src)}")
    for p, e in failed_pages[:5]:
        print("   страница не прочитана:", p, e)

    res = []
    with ThreadPoolExecutor(max_workers=THREADS) as ex:
        futs = [ex.submit(check, u) for u in link_src]
        for f in as_completed(futs):
            res.append(f.result())

    buckets = {"OK": [], "BROKEN": [], "ANTIBOT": [], "NET": []}
    for u, st, err in res:
        buckets[classify(st, u, err)].append((st, u))
    dom = {}
    for u in link_src:
        h = (urllib.parse.urlsplit(u).hostname or "").lower()
        dom[h] = dom.get(h, 0) + 1
    print("   домены:", ", ".join(f"{h}({c})" for h, c in sorted(dom.items(), key=lambda x: -x[1])[:12]))
    print(f"D) проверено {len(res)} за {time.time() - t0:.0f} с: OK {len(buckets['OK'])}, "
          f"BROKEN {len(buckets['BROKEN'])}, ANTIBOT {len(buckets['ANTIBOT'])}, NET {len(buckets['NET'])}")
    event_read = [x for x in src_pages if "/event/" in x[0]]
    with_ext = [x for x in event_read if x[2] > 0]
    with_src = [x for x in event_read if x[1]]
    print(f"F) страниц событий прочитано {len(event_read)}; с внешними ссылками {len(with_ext)}; "
          f"с текстовым путём к источнику/билетам {len(with_src)}")
    if buckets["BROKEN"]:
        print("E) БИТЫЕ ССЫЛКИ (источник -> ссылка):")
        for st, u in sorted(buckets["BROKEN"], key=lambda x: x[1]):
            print(f"   {st}  {u}   <- {link_src.get(u, '')}")
    if buckets["NET"]:
        print("   не проверились сетью:")
        for st, u in buckets["NET"][:10]:
            print(f"   {st}  {u}")
    print("ИТОГ:", "контроль OK" if ok_cases else "КОНТРОЛЬ ПРОВАЛЕН",
          "| битых", len(buckets["BROKEN"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
