#!/usr/bin/env python3
"""Сенсор 1241: ВНУТРЕННИЕ ссылки mypins.site, которые тратят лишний редирект.

Предыдущий сенсор 1137 проверял только «бита ли» ссылка и РАЗВОРАЧИВАЛ редиректы
(финальный код — арбитр), поэтому класс «внутренняя ссылка ведёт на 301/308 вместо
конечного URL» не мерился вообще. Лишний хоп = потеря краулингового бюджета и
link equity (SEO), поэтому мерить надо БЕЗ разворота.

Классы (запрос без follow):
  OK_200        — 200 сразу, ссылка правильная
  REDIRECT      — 301/302/307/308 → Location (дефект, если цель внутренняя 200)
  DEAD          — 404/410/5xx
  NET           — сеть/таймаут сенсора (НЕ дефект сайта, считается отдельно)
  EXTERNAL      — хост не наш (пропускаем)

0 запросов к базе Supabase. Только прод.

CONTROL=1 — подставляет контрольный заведомо редиректящий URL в начало списка.
"""
import os
import re
import ssl
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlparse, urlunparse

BASE = "https://mypins.site"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE

CONTROL_URL = "https://armagedroid36-blip.github.io/events-map/"
CONTROL = os.environ.get("CONTROL") == "1"
SAMPLE_PAGES = int(os.environ.get("SAMPLE_PAGES", "30"))
CAP_LINKS = int(os.environ.get("CAP_LINKS", "80"))
SEED = int(os.environ.get("SEED", "1241"))

HREF_RE = re.compile(r'href=["\']([^"\'#]+)', re.I)


def fetch(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, b"", dict(e.headers or {})
    except Exception:
        return 0, b"", {}


def norm(href, page):
    u = urlparse(urljoin(page, href))
    if u.scheme not in ("http", "https"):
        return None
    return urlunparse((u.scheme, u.netloc.lower(), u.path or "/", "", u.query, ""))


def is_ours(u):
    h = urlparse(u).netloc.lower()
    return h in ("mypins.site", "www.mypins.site")


def status_class(url):
    """Запрос БЕЗ follow: редирект — дефект, а не норма."""
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None

    opener = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=CTX))
    try:
        with opener.open(req, timeout=20) as r:
            return "OK_200", r.status, ""
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            return "REDIRECT", e.code, (e.headers or {}).get("Location", "") or ""
        return "DEAD", e.code, ""
    except Exception:
        return "NET", 0, ""


def sitemap_urls():
    st, body, _ = fetch(BASE + "/sitemap.xml")
    if st != 200:
        return []
    text = body.decode("utf-8", "replace")
    locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", text)
    # индекс sitemap'ов
    if locs and all(l.endswith(".xml") for l in locs[:5]):
        out = []
        for l in locs[:20]:
            s2, b2, _ = fetch(l)
            if s2 == 200:
                out.extend(re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", b2.decode("utf-8", "replace")))
        return out
    return locs


def main():
    urls = sitemap_urls()
    print(f"sitemap URL: {len(urls)}")
    pages = [u for u in urls if not u.endswith(".xml")]
    import random
    random.seed(SEED)
    sample = random.sample(pages, min(SAMPLE_PAGES, len(pages))) if pages else [BASE + "/"]

    links, src = {}, {}
    for p in sample:
        st, body, _ = fetch(p)
        if st != 200:
            continue
        for href in HREF_RE.findall(body.decode("utf-8", "replace")):
            u = norm(href, p)
            if not u or not is_ours(u):
                continue
            # ПИТФОЛ (поймала на себе): нормализация со снятием хвостового "/"
            # превращала КАЖДУЮ правильную ссылку в ложный 301. Ссылку проверяем
            # ровно в том виде, как она напечатана в HTML.
            if u not in links:
                links[u] = p
    print(f"страниц-источников: {len(sample)}, уникальных внутренних ссылок: {len(links)}")

    targets = list(links.items())[:CAP_LINKS]
    if CONTROL:
        targets = [(CONTROL_URL, "CONTROL")] + targets
        print("CONTROL: добавлена заведомо редиректящая ссылка")

    with ThreadPoolExecutor(max_workers=8) as ex:
        res = list(ex.map(lambda kv: (kv[0], kv[1], status_class(kv[0])), targets))

    counts = {}
    bad = []
    for u, p, (cls, code, loc) in res:
        counts[cls] = counts.get(cls, 0) + 1
        if cls == "REDIRECT":
            bad.append((u, code, loc, p))
        elif cls == "DEAD":
            bad.append((u, code, "", p))

    print("КЛАССЫ:", ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))

    redirects = [b for b in bad if b[1] in (301, 302, 303, 307, 308)]
    deads = [b for b in bad if b[1] not in (301, 302, 303, 307, 308)]
    print(f"\nРЕДИРЕКТНЫХ внутренних ссылок: {len(redirects)}")
    for u, code, loc, p in redirects[:15]:
        print(f"  [{code}] {u} -> {loc}   (со страницы {p})")
    print(f"МЁРТВЫХ внутренних ссылок: {len(deads)}")
    for u, code, _, p in deads[:15]:
        print(f"  [{code}] {u}   (со страницы {p})")

    if CONTROL:
        ctrl = [r for r in res if r[0] == CONTROL_URL]
        ok = bool(ctrl) and ctrl[0][2][0] == "REDIRECT"
        print(f"КОНТРОЛЬ: {'PASS' if ok else 'FAIL'} (контрольная ссылка распознана как {ctrl[0][2][0] if ctrl else 'нет'})")
        return 0 if ok else 1

    return 0 if len(redirects) == 0 else 4


if __name__ == "__main__":
    sys.exit(main())
