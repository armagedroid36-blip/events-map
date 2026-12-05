#!/usr/bin/env python3
"""Сенсор: og:image / twitter:image страниц событий — наличие, абсолютность, живость."""
import os, random, re, subprocess, sys, tempfile, urllib.request, urllib.parse

SITE = "https://mypins.site"
SAMPLE = int(os.environ.get("SAMPLE", "30"))
SEED = int(os.environ.get("SEED", "1270"))
CTL = os.environ.get("CONTROL") == "1"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
TMP = os.path.join(os.environ.get("LOCALAPPDATA", tempfile.gettempdir()), "Temp")
os.makedirs(TMP, exist_ok=True)

def fetch(url, timeout=25, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read()
        return r.status, r.headers.get("content-type", ""), body

def curl(url, timeout=30):
    out = os.path.join(TMP, "dot1270-body.bin")
    p = subprocess.run(["curl", "-sS", "-L", "--max-time", str(timeout), "-A", UA,
                        "-o", out, "-w", "%{http_code} %{content_type}", url],
                       capture_output=True, text=True)
    code, _, ct = (p.stdout.strip().partition(" ")[0], None, p.stdout.strip().partition(" ")[2])
    try:
        with open(out, "rb") as f:
            body = f.read()
    except OSError:
        body = b""
    try:
        return int(code or 0), ct, body
    except ValueError:
        return 0, ct, body

def get(url):
    try:
        return fetch(url)
    except Exception:
        return curl(url)

def sitemap_urls():
    st, ct, body = get(SITE + "/sitemap.xml")
    txt = body.decode("utf-8", "replace")
    return re.findall(r"<loc>([^<]+)</loc>", txt)

def meta(html, prop):
    m = re.search(r'<meta[^>]+(?:property|name)=["\']%s["\'][^>]+content=["\']([^"\']*)["\']' % re.escape(prop), html, re.I)
    if not m:
        m = re.search(r'<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:property|name)=["\']%s["\']' % re.escape(prop), html, re.I)
    return m.group(1).strip() if m else ""

def main():
    urls = sitemap_urls()
    ev = [u for u in urls if re.search(r"/event/[0-9a-f]{8}", u) and "/en/" not in u]
    print("sitemap URL:", len(urls), "RU event:", len(ev))
    if not ev:
        print("СБОЙ ЗАМЕРА: нет страниц событий"); return 3
    random.seed(SEED)
    sample = random.sample(ev, min(SAMPLE, len(ev)))
    if CTL:
        sample = ["https://mypins.site/event/00000000-0000-0000-0000-000000000000/ctl/"] + sample[:3]
    probs = []
    fallback = 0; with_img = 0
    for u in sample:
        st, ct, body = get(u)
        if st != 200:
            probs.append(("PAGE_STATUS:%s" % st, u)); continue
        h = body.decode("utf-8", "replace")
        og = meta(h, "og:image")
        tw = meta(h, "twitter:image")
        if not og:
            probs.append(("NO_OG_IMAGE", u)); continue
        if not og.startswith("http"):
            probs.append(("REL_OG:%s" % og, u)); continue
        if "logo.png" in og:
            fallback += 1; continue
        with_img += 1
        ist, ict, ibody = get(og)
        if ist != 200:
            probs.append(("IMG_STATUS:%s:%s" % (ist, og), u))
        elif not ict.startswith("image/"):
            probs.append(("NOT_IMAGE:%s:%s" % (ict, og), u))
        else:
            pass
    print("проверено страниц:", len(sample))
    print("с og:image кроме логотипа:", with_img, "| фолбэк logo.png:", fallback)
    for c, u in probs:
        print("PROBLEM", c, u)
    print("ПРОБЛЕМ:", len(probs))
    return 4 if probs else 0

sys.exit(main())
