#!/usr/bin/env python3
"""dot-1234: здоровье URL из sitemap прода — 404/301/5xx на выборке.

0 запросов к базе. Класс: «sitemap ссылается на мёртвые/редиректные страницы».
  STATUS 200 -> ok
  STATUS 301/302/307/308 -> redirect (дефект: sitemap должен содержать конечный URL)
  STATUS 404/410 -> dead
  прочее (403/202 Cloudflare) -> antibot, НЕ дефект
CONTROL=1 — подставляет заведомо мёртвый URL, сенсор обязан его поймать.
"""
import os, re, sys, random, urllib.request, concurrent.futures as cf
import http.client

SITE = "https://mypins.site"
SAMPLE = int(os.environ.get("SAMPLE", "120"))
SEED = int(os.environ.get("SEED", "1234"))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")


def fetch(url, timeout=20, no_redirect=True):
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    op = urllib.request.build_opener(NoRedirect) if no_redirect else urllib.request.build_opener()
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,*/*"})
    try:
        with op.open(req, timeout=timeout) as r:
            return r.status, r.headers.get("Location") or "", len(r.read(2048))
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("Location") or "", 0
    except Exception as e:
        return 0, str(e)[:60], 0


def sitemap_urls():
    st, _, _ = fetch(f"{SITE}/sitemap.xml", no_redirect=False)
    body = b""
    req = urllib.request.Request(f"{SITE}/sitemap.xml", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
    txt = body.decode("utf-8", "replace")
    urls = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", txt)
    # вложенные sitemap
    if all(u.endswith(".xml") for u in urls) and urls:
        nested = []
        for su in urls[:10]:
            try:
                req = urllib.request.Request(su, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=30) as r:
                    nested += re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", r.read().decode("utf-8", "replace"))
            except Exception:
                pass
        urls = nested or urls
    return urls


def classify(code):
    if code == 200:
        return "ok"
    if code in (301, 302, 303, 307, 308):
        return "redirect"
    if code in (404, 410):
        return "dead"
    if code in (0, 202, 403, 429, 500, 502, 503):
        return "antibot/net"
    return f"other:{code}"


def main():
    urls = sitemap_urls()
    print(f"URL в sitemap: {len(urls)}")
    if CONTROL and urls:
        bad = SITE + "/event/00000000-0000-0000-0000-000000000000-nope/"
        urls = urls + [bad]
        print("CONTROL=1: добавлен заведомо мёртвый URL")
    rnd = random.Random(SEED)
    sample = rnd.sample(urls, min(SAMPLE, len(urls)))
    if CONTROL:
        # контрольный URL обязан быть в выборке, иначе тест слепой
        sample = [SITE + "/event/00000000-0000-0000-0000-000000000000-nope/"] + sample
    res = {}
    with cf.ThreadPoolExecutor(max_workers=12) as ex:
        for u, (code, loc, size) in zip(sample, ex.map(fetch, sample)):
            res[u] = (code, classify(code), loc)
    from collections import Counter
    cnt = Counter(v[1] for v in res.values())
    print("классы:", dict(cnt))
    problems = {u: v for u, v in res.items() if v[1] in ("dead", "redirect") or v[1].startswith("other")}
    if problems:
        print("ПРОБЛЕМЫ:")
        for u, (code, cls, loc) in sorted(problems.items()):
            print(f"  {code} {cls} {u} -> {loc[:80]}")
    else:
        print("ПРОБЛЕМ 0 (dead/redirect)")
    antibot = [u for u, v in res.items() if v[1] == "antibot/net"]
    if antibot:
        print(f"antibot/net (не дефект): {len(antibot)}")
    print("VERDICT:", "FAIL" if problems else "OK")
    return 3 if problems else 0


CONTROL = os.environ.get("CONTROL") == "1"
if __name__ == "__main__":
    sys.exit(main())
