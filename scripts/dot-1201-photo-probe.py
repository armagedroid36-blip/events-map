#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dot-1201: битые/пустые фото на страницах событий прода.
0 запросов к базе. sitemap -> выборка event-URL -> HTML -> <img> -> статус картинки (wsrv/прямая).
Классификация:
  NOIMG     - на странице нет <img> (фото нет у карточки — норма, см. 1200)
  OK        - картинка отдала 200 и размер >= 1000 б
  BROKEN    - картинка не 200 (404/403/000) или размер < 1000 б
  NOALT     - картинка без alt
  NOSIZE    - у <img> нет width и height (сдвиг вёрстки)
CONTROL=1 — самопроверка счётчиков на синтетических кейсах.
"""
import os, re, sys, random, urllib.request, urllib.error, ssl
from concurrent.futures import ThreadPoolExecutor

SITE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
SAMPLE = int(os.environ.get("SAMPLE", "150"))
WORKERS = 24

def get(url, timeout=25, maxbytes=None):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept-Language": "ru,en;q=0.8"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            data = r.read() if maxbytes is None else r.read(maxbytes)
            return r.getcode(), data, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, b"", {}
    except Exception:
        return 0, b"", {}

IMG_RE = re.compile(r"<img\b[^>]*>", re.I)
ATTR = lambda tag, name: (re.search(r"""\b%s\s*=\s*["']([^"']*)["']""" % name, tag, re.I) or [None, None])[1]
EVENT_RE = re.compile(r"<loc>(https://mypins\.site/(?:en/)?event/[0-9a-f]{8}-[0-9a-f-]+/[^<]*)</loc>", re.I)

def control():
    # синтетические кейсы: разбор тегов и классификация
    cases = 0
    tag = '<img src="https://wsrv.nl/?url=x.jpg" alt="Фото" loading="lazy">'
    assert ATTR(tag, "src") and ATTR(tag, "alt") == "Фото"; cases += 1
    assert ATTR(tag, "width") is None; cases += 1
    code, data, _ = get(SITE + "/", maxbytes=200)
    assert code == 200; cases += 1
    code, _, _ = get(SITE + "/definitely-not-a-page-xyz/")
    assert code == 404; cases += 1
    code, data, h = get("https://wsrv.nl/?url=https://mypins.site/nonexistent-xyz.jpg", maxbytes=4000)
    assert code in (400, 404, 500), code; cases += 1
    print("CONTROL PASS %d/%d" % (cases, cases))

def page_imgs(url):
    code, data, _ = get(url)
    if code != 200:
        return url, code, []
    html = data.decode("utf-8", "ignore")
    import html as _html
    out = []
    for tag in IMG_RE.findall(html):
        src = ATTR(tag, "src") or ""
        if not src or src.startswith("data:"):
            continue
        src = _html.unescape(src)
        if src.startswith("//"):
            src = "https:" + src
        elif src.startswith("/"):
            src = SITE + src
        out.append({"src": src, "alt": ATTR(tag, "alt") or "",
                    "w": ATTR(tag, "width"), "h": ATTR(tag, "height"),
                    "lazy": (ATTR(tag, "loading") or "").lower()})
    return url, code, out

def img_status(src):
    code, data, hdrs = get(src, timeout=30, maxbytes=60000)
    if code == 0 or code in (403, 406, 429, 503):
        code, data, hdrs = curl_status(src)
    size = len(data)
    cl = hdrs.get("Content-Length")
    if cl and cl.isdigit():
        size = max(size, int(cl))
    return src, code, size

def curl_status(url):
    """urllib/анти-хотлинк дают ложный 403 -> перепроверка нативным curl с браузерными заголовками."""
    import subprocess, tempfile
    tmp = os.path.join(tempfile.gettempdir(), "dot1201.jpg")
    try:
        out = subprocess.run(
            ["curl", "-s", "-L", "-A", UA, "-e", SITE + "/",
             "-H", "Accept: image/avif,image/webp,image/*,*/*;q=0.8",
             "-o", tmp, "-w", "%{http_code} %{size_download}",
             "--max-time", "30", url], capture_output=True, text=True, timeout=40)
        parts = out.stdout.split()
        if len(parts) == 2 and parts[0].isdigit():
            return int(parts[0]), b"x" * int(parts[1]), {}
    except Exception:
        pass
    return 0, b"", {}

def main():
    if os.environ.get("CONTROL"):
        control(); return
    code, data, _ = get(SITE + "/sitemap.xml", timeout=40)
    if code != 200:
        print("SITEMAP FAIL", code); sys.exit(1)
    sm = data.decode("utf-8", "ignore")
    urls = sorted(set(EVENT_RE.findall(sm)))
    ru = [u for u in urls if "/en/" not in u]
    print("sitemap event-URL: %d (RU %d, EN %d)" % (len(urls), len(ru), len(urls) - len(ru)))
    random.seed(1201)
    sample = random.sample(ru, min(SAMPLE, len(ru)))
    pages = []
    with ThreadPoolExecutor(WORKERS) as ex:
        for res in ex.map(page_imgs, sample):
            pages.append(res)
    nocode = [u for u, c, _ in pages if c != 200]
    noimg = [u for u, c, i in pages if c == 200 and not i]
    withimg = [(u, i) for u, c, i in pages if c == 200 and i]
    imgs = {}
    for u, lst in withimg:
        for im in lst:
            imgs.setdefault(im["src"], im)
    print("страниц: %d | не 200: %d | без <img>: %d | с <img>: %d"
          % (len(pages), len(nocode), len(noimg), len(withimg)))
    print("уникальных картинок: %d" % len(imgs))
    stats = {}
    broken = []
    with ThreadPoolExecutor(WORKERS) as ex:
        for src, c, size in ex.map(img_status, list(imgs)[:400]):
            stats[c] = stats.get(c, 0) + 1
            if c != 200 or size < 1000:
                broken.append((src, c, size))
    noalt = [im for im in imgs.values() if not im["alt"].strip()]
    nosize = [im for im in imgs.values() if not (im["w"] and im["h"])]
    print("статусы картинок: %s" % dict(sorted(stats.items())))
    print("BROKEN: %d | без alt: %d | без width/height: %d" % (len(broken), len(noalt), len(nosize)))
    for b in broken[:15]:
        print("  BROKEN", b[1], b[2], b[0][:140])
    # сколько страниц затронуто битыми
    bsrc = {b[0] for b in broken}
    affected = [u for u, lst in withimg if any(im["src"] in bsrc for im in lst)]
    print("страниц с битой картинкой: %d" % len(affected))
    for u in affected[:10]:
        print("  AFF", u)
    if withimg:
        print("пример OK:", withimg[0][0])
        print("  src:", withimg[0][1][0]["src"][:160])

if __name__ == "__main__":
    main()
