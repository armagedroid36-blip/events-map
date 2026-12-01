#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dot-1207: сколько страниц событий с фото и у всех ли <img> есть width/height,
и совпадает ли отношение width/height с РЕАЛЬНЫМ отношением файла (не сплющено).
0 запросов к базе. SAMPLE=250 по умолчанию, seed 1207.
"""
import os, re, sys, json, random, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
SAMPLE = int(os.environ.get("SAMPLE", "250"))
SEED = int(os.environ.get("SEED", "1207"))
TIMEOUT = 20
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
      "Accept": "text/html,image/*,*/*"}


def get(url, limit=None, binary=False):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        if limit:
            data = r.read(limit)
        else:
            data = r.read()
    return data if binary else data.decode("utf-8", "ignore")


def sitemap_urls():
    xml = get(BASE + "/sitemap.xml")
    locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", xml)
    out = []
    if "<sitemapindex" in xml:
        for sm in locs[:6]:
            try:
                child = get(sm)
            except Exception:
                continue
            out += re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", child)
    else:
        out = locs
    ev = [u for u in out if re.search(r"/event/", u) and "/en/" not in u]
    return out, ev


IMG_RE = re.compile(r"<img\b[^>]*>", re.I)


def attr(tag, name):
    m = re.search(r'\b' + name + r'\s*=\s*"([^"]*)"', tag, re.I) or \
        re.search(r"\b" + name + r"\s*=\s*'([^']*)'", tag, re.I)
    return m.group(1) if m else None


def page_probe(url):
    try:
        html = get(url)
    except Exception as e:
        return {"url": url, "err": type(e).__name__}
    imgs = []
    for tag in IMG_RE.findall(html):
        src = attr(tag, "src") or ""
        if not src or src.startswith("data:"):
            continue
        imgs.append({"src": src, "w": attr(tag, "width"), "h": attr(tag, "height"),
                     "alt": bool((attr(tag, "alt") or "").strip())})
    return {"url": url, "imgs": imgs, "html": html}


def img_dims(url):
    """Размеры из первых байтов: JPEG SOF, PNG IHDR, GIF, WebP. None если не разобрать."""
    try:
        b = get(url, limit=65536, binary=True)
    except Exception:
        return None
    if b[:8] == b"\x89PNG\r\n\x1a\n" and len(b) > 24:
        return int.from_bytes(b[16:20], "big"), int.from_bytes(b[20:24], "big")
    if b[:3] == b"GIF" and len(b) > 10:
        return int.from_bytes(b[6:8], "little"), int.from_bytes(b[8:10], "little")
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        if b[12:16] == b"VP8X" and len(b) > 30:
            w = 1 + int.from_bytes(b[24:27], "little")
            h = 1 + int.from_bytes(b[27:30], "little")
            return w, h
        if b[12:16] == b"VP8 " and len(b) > 30:
            w = int.from_bytes(b[26:28], "little") & 0x3FFF
            h = int.from_bytes(b[28:30], "little") & 0x3FFF
            return w, h
        if b[12:16] == b"VP8L" and len(b) > 25:
            v = int.from_bytes(b[21:25], "little")
            return (v & 0x3FFF) + 1, ((v >> 14) & 0x3FFF) + 1
        return None
    if b[:2] == b"\xff\xd8":
        i = 2
        n = len(b)
        while i + 9 < n:
            if b[i] != 0xFF:
                i += 1
                continue
            m = b[i + 1]
            if m in (0xD8, 0xD9) or 0xD0 <= m <= 0xD7:
                i += 2
                continue
            seglen = int.from_bytes(b[i + 2:i + 4], "big")
            if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB):
                h = int.from_bytes(b[i + 5:i + 7], "big")
                w = int.from_bytes(b[i + 7:i + 9], "big")
                return w, h
            i += 2 + seglen
        return None
    return None


def main():
    all_urls, ev = sitemap_urls()
    print(f"sitemap URL: {len(all_urls)}, RU event: {len(ev)}")
    if not ev:
        print("НЕТ event-URL — сайт/карта не прочитались")
        return 2
    rnd = random.Random(SEED)
    sample = rnd.sample(ev, min(SAMPLE, len(ev)))
    res = []
    with ThreadPoolExecutor(max_workers=24) as ex:
        for r in ex.map(page_probe, sample):
            res.append(r)
    err = [r for r in res if "err" in r]
    pages = [r for r in res if "err" not in r]
    with_img = [r for r in pages if r["imgs"]]
    no_attr = [r for r in with_img if not all(i["w"] and i["h"] for i in r["imgs"])]
    total_imgs = sum(len(r["imgs"]) for r in with_img)
    imgs_ok = sum(1 for r in with_img for i in r["imgs"] if i["w"] and i["h"])
    print(f"страниц проверено {len(pages)}, сетевых ошибок {len(err)}")
    print(f"страниц с фото: {len(with_img)}; тегов <img>: {total_imgs}; с width+height: {imgs_ok}")
    print(f"страниц, где хоть один <img> БЕЗ размеров: {len(no_attr)}")
    for r in no_attr[:8]:
        bad = [i["src"][:90] for i in r["imgs"] if not (i["w"] and i["h"])]
        print("  NOATTR", r["url"].replace(BASE, ""), bad[:2])
    # сверка отношения у подвыборки
    flat = [(r["url"], i) for r in with_img for i in r["imgs"] if i["w"] and i["h"]]
    chk = flat[:25]
    same = diff = unknown = 0
    for purl, im in chk:
        src = im["src"]
        if src.startswith("//"):
            src = "https:" + src
        elif src.startswith("/"):
            src = BASE + src
        d = img_dims(src)
        if not d:
            unknown += 1
            continue
        r_attr = float(im["w"]) / float(im["h"])
        r_real = d[0] / d[1]
        d_pct = abs(r_attr - r_real) / r_real * 100
        if d_pct <= 3:
            same += 1
        else:
            diff += 1
            print(f"  RATIO-DIFF {purl.replace(BASE,'')} attr {im['w']}x{im['h']} real {d[0]}x{d[1]} ({d_pct:.1f}%)")
    print(f"сверка отношения: проверено {len(chk)}, совпало {same}, расхождений {diff}, размер неизвестен {unknown}")
    css = ""
    if with_img:
        css = with_img[0].get("html", "")
    print("css height:auto у картинок:", bool(re.search(r"height\s*:\s*auto", css)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
