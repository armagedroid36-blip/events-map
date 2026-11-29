#!/usr/bin/env python3
"""dot-1161: инлайн <style> на статических страницах — одинаков ли он везде
и сколько реально стоит кэшируемым файлом. 0 запросов к базе."""
import gzip, hashlib, re, random, sys, urllib.request, urllib.error

SITE = "https://mypins.site"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
STYLE_RE = re.compile(r"<style[^>]*>([\s\S]*?)</style>", re.I)
CSSLINK_RE = re.compile(r'<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"', re.I)


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read().decode("utf-8", "replace"), r.status


def gzlen(s):
    return len(gzip.compress(s.encode("utf-8"), 9))


def main():
    html, st = get(SITE + "/sitemap.xml")
    if st != 200:
        print("sitemap", st); return 1
    urls = re.findall(r"<loc>(.*?)</loc>", html)
    if "/nope-1161" in urls:
        print("bad"); return 1
    events = [u for u in urls if "/event/" in u]
    showcase = [u for u in urls if u.rstrip("/").endswith(("mypins.site", "/bali", "/cyprus", "/da-nang"))]
    random.seed(1161)
    sample = [SITE + "/"] + showcase[:3] + random.sample(events, 20)
    rows = []
    for u in sample:
        try:
            h, s = get(u)
        except Exception as e:
            print("ERR", u, repr(e)[:80]); continue
        inl = STYLE_RE.findall(h)
        csslinks = CSSLINK_RE.findall(h)
        css = "".join(inl)
        rows.append({
            "url": u.replace(SITE, ""), "status": s, "nstyle": len(inl),
            "css_bytes": len(css.encode()), "css_gzip": gzlen(css),
            "hash": hashlib.md5(css.encode()).hexdigest()[:8],
            "html_bytes": len(h.encode()), "html_gzip": gzlen(h),
            "links": csslinks,
        })
    print(f"прочитано страниц: {len(rows)}")
    hashes = {}
    for r in rows:
        hashes.setdefault(r["hash"], []).append(r["url"])
        print(f'{r["status"]} {r["url"][:60]:<60} style={r["nstyle"]} css={r["css_bytes"]} gz={r["css_gzip"]} html_gz={r["html_gzip"]} link={len(r["links"])} h={r["hash"]}')
    print("уникальных хэшей инлайн-CSS:", len(hashes))
    base = max(rows, key=lambda r: len(hashes.get(r["hash"], [])))
    # подтверждение дубликата: тот же текст лежит отдельным .css ассетом?
    alt = [r for r in rows if r["links"]]
    print("страниц с <link rel=stylesheet>:", len(alt), [r["url"] for r in alt][:5])
    if alt:
        href = alt[0]["links"][0]
        url = href if href.startswith("http") else SITE + href
        try:
            cssf, s = get(url)
            h = hashlib.md5(cssf.encode()).hexdigest()[:8]
            print(f"внешний CSS {href} status={s} bytes={len(cssf.encode())} gz={gzlen(cssf)} hash={h} совпадает_с_инлайном={h == base['hash']}")
        except Exception as e:
            print("внешний CSS ошибка:", repr(e)[:80])
    gz = base["css_gzip"]
    print(f"стоимость: 1-й заход +{gz} б gzip к HTML; при переходе на 3 страницы дублирование {2*gz} б gzip")
    return 0


if __name__ == "__main__":
    sys.exit(main())
