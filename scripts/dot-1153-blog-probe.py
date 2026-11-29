#!/usr/bin/env python3
"""dot-1153: /blog/* — ссылки на события, свежесть дат, инварианты страницы.

0 запросов к базе: sitemap прода + HTML страниц. Встроенный контроль CASES.
Питфолы: HTML-сущности в href, абсолютные ссылки на свой хост, якоря/фрагменты,
служебные ссылки (sitemap, rss, /admin) не считать путём к событиям.
"""
import re, urllib.request, ssl, gzip, sys, html, datetime

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE

MONTHS_RU = {"января":1,"февраля":2,"марта":3,"апреля":4,"мая":5,"июня":6,"июля":7,
             "августа":8,"сентября":9,"октября":10,"ноября":11,"декабря":12}
MONTHS_EN = {m.lower(): i for i, m in enumerate(
    ["January","February","March","April","May","June","July","August",
     "September","October","November","December"], 1)}


def get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        d = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            d = gzip.decompress(d)
        return r.status, d.decode("utf-8", "replace")


def norm_href(h):
    h = html.unescape(h.strip())
    h = h.split("#")[0]
    if not h:
        return ""
    if h.startswith("//"):
        h = "https:" + h
    if h.startswith(BASE):
        h = h[len(BASE):]
    if h.startswith("http"):
        return ""  # внешняя
    if not h.startswith("/"):
        return ""
    return re.sub(r"/{2,}", "/", h)


CITY_RE = re.compile(r"^/(en/)?(bali|cyprus|da-nang|nha-trang|larnaca|limassol|nicosia|paphos)/?$")
EVENT_RE = re.compile(r"^/(en/)?event/[0-9a-f-]{36}([-/]|$)")
CAT_RE = re.compile(r"^/(en/)?(bali|cyprus|da-nang|nha-trang)/[a-z-]+/?$")


def classify(hrefs):
    out = {"event": [], "city": [], "cat": [], "other": []}
    for h in hrefs:
        if not h:
            continue
        if EVENT_RE.match(h):
            out["event"].append(h)
        elif CITY_RE.match(h):
            out["city"].append(h)
        elif CAT_RE.match(h):
            out["cat"].append(h)
        else:
            out["other"].append(h)
    return out


def dates_in(text):
    """Даты в тексте: '14 ноября 2026' и 'November 14, 2026'."""
    res = []
    for d, m, y in re.findall(r"\b(\d{1,2})\s+([а-яё]+)\s+(\d{4})\b", text):
        mm = MONTHS_RU.get(m.lower())
        if mm:
            try: res.append(datetime.date(int(y), mm, int(d)))
            except ValueError: pass
    for m, d, y in re.findall(r"\b([A-Z][a-z]+)\s+(\d{1,2}),\s*(\d{4})\b", text):
        mm = MONTHS_EN.get(m.lower())
        if mm:
            try: res.append(datetime.date(int(y), mm, int(d)))
            except ValueError: pass
    return res


def visible(htmltext):
    t = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", htmltext)
    t = re.sub(r"(?s)<[^>]+>", " ", t)
    t = html.unescape(t)
    return re.sub(r"\s+", " ", t).strip()


def canon_of(htmltext):
    m = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)["\']', htmltext) or \
        re.search(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']canonical["\']', htmltext)
    return m.group(1) if m else ""


def check_page(url, st, body):
    links = [norm_href(h) for h in re.findall(r'<a[^>]+href=["\']([^"\']+)["\']', body)]
    uniq = sorted(set(h for h in links if h))
    cls = classify(uniq)
    vtext = visible(body)
    title = (re.search(r"(?is)<title>(.*?)</title>", body) or [None, ""])[1]
    title = html.unescape(re.sub(r"\s+", " ", title)).strip()
    h1 = re.findall(r"(?is)<h1[^>]*>(.*?)</h1>", body)
    h1 = [visible(x) for x in h1]
    h2 = [visible(x) for x in re.findall(r"(?is)<h2[^>]*>(.*?)</h2>", body)]
    imgs = re.findall(r"<img\b[^>]*>", body, re.I)
    imgs_noalt = [i for i in imgs if not re.search(r'alt=["\'][^"\']+["\']', i)]
    noindex = bool(re.search(r'<meta[^>]+name=["\']robots["\'][^>]*content=["\'][^"\']*noindex', body, re.I))
    return {
        "url": url, "status": st, "title": title, "canon": canon_of(body),
        "noindex": noindex, "h1": h1, "h2n": len(h2),
        "words": len(vtext.split()), "links": len(uniq),
        "event": cls["event"], "city": cls["city"], "cat": cls["cat"],
        "imgs": len(imgs), "imgs_noalt": len(imgs_noalt),
        "dates": dates_in(vtext), "text": vtext,
    }


CASES = [
    ("/event/1234abcd-1234-abcd-1234-abcd1234abcd-title/", "event", True),
    ("/en/event/1234abcd-1234-abcd-1234-abcd1234abcd-title/", "event", True),
    ("/event/1234abcd-1234-abcd-1234-abcd1234abcd-title/#top", "event", True),
    ("https://mypins.site/bali/", "city", True),
    ("/bali/exhibition/", "cat", True),
    ("/blog/", "other", False),
    ("/blog/sobytiya-na-bali/", "other", False),
    ("/sitemap.xml", "other", False),
    ("https://t.me/x", "other", False),
    ("/en/cyprus/", "city", True),
]


def self_test():
    ok = 0
    for href, kind, want in CASES:
        h = norm_href(href)
        c = classify([h])
        got = [k for k, v in c.items() if v]
        hit = got[0] if got else "other"
        if hit == kind:
            ok += 1
        else:
            print(f"  CASE FAIL {href} -> {hit} (want {kind})")
    # даты
    if dates_in("14 ноября 2026 и November 14, 2026") == [datetime.date(2026,11,14)]*2:
        ok += 1
    else:
        print("  CASE FAIL dates")
    if dates_in("Women in Wine #3, 20 ноября") == []:
        ok += 1
    else:
        print("  CASE FAIL dates-negative")
    print(f"КОНТРОЛЬ СЕНСОРА: {ok}/{len(CASES)+2}")
    return ok, len(CASES) + 2


def main():
    ok, tot = self_test()
    if ok != tot:
        print("СЕНСОР НЕ ПРОШЁЛ КОНТРОЛЬ — результат недействителен")
        sys.exit(1)
    today = datetime.date.today()
    print(f"сегодня: {today}")
    st, xml = get(BASE + "/sitemap.xml")
    urls = re.findall(r"<loc>([^<]+)</loc>", xml)
    blogs = sorted(u for u in urls if "/blog" in u)
    print(f"sitemap: {st}, URL {len(urls)}, blog {len(blogs)}\n")
    rows = []
    for u in blogs:
        try:
            s, b = get(u)
        except Exception as e:
            print(f"{u}: NETERR {e}")
            continue
        r = check_page(u, s, b)
        rows.append(r)
        canon_ok = r["canon"].rstrip("/") == u.rstrip("/")
        past = [d for d in r["dates"] if d < today]
        flags = []
        if s != 200: flags.append("HTTP" + str(s))
        if not canon_ok: flags.append("CANONΔ=" + r["canon"])
        if r["noindex"]: flags.append("NOINDEX")
        if len(r["h1"]) != 1: flags.append(f"H1={len(r['h1'])}")
        if not r["event"]: flags.append("НЕТ-ссылок-на-события")
        if past: flags.append(f"прошедшие-даты={len(past)}:{min(past)}")
        if r["imgs_noalt"]: flags.append(f"img-без-alt={r['imgs_noalt']}")
        if r["words"] < 300: flags.append(f"текст={r['words']}сл")
        print(f"{u}\n  status {s} words {r['words']} h2 {r['h2n']} imgs {r['imgs']} "
              f"links {r['links']} | event {len(r['event'])} city {len(r['city'])} cat {len(r['cat'])} "
              f"| dates {len(r['dates'])}, прошедших {len(past)}")
        print("  FLAGS:", ", ".join(flags) if flags else "нет")
    print(f"\nИТОГО страниц: {len(rows)}, статус 200: {sum(1 for r in rows if r['status']==200)}, "
          f"без ссылок на события: {sum(1 for r in rows if not r['event'])}, "
          f"с прошедшими датами: {sum(1 for r in rows if any(d < today for d in r['dates']))}")


if __name__ == "__main__":
    main()
