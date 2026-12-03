#!/usr/bin/env python3
"""dot-1238: hreflang/canonical ЛЕНДИНГОВ + реципрокность с EN-двойником.

0 запросов к базе: sitemap прода -> посадочные (город, город/категория, /en/...)
-> HTML -> canonical и hreflang. Классы:
  SELF    canonical == собственный URL (страница себя канонизирует)
  ALIAS   canonical ведёт на ДРУГОЙ URL из sitemap (дизайн-консолидация, 1237)
  BAD     canonical пуст или ведёт вне sitemap
Для SELF-страниц требуется пара: hreflang ru + en + x-default.
Реципрокность: берём hreflang-en URL и проверяем, что у EN-страницы hreflang-ru
указывает обратно на исходный RU URL.
CONTROL=1: подставляет заведомо битую страницу (нет hreflang) -> должен дать провал.
"""
import os, re, sys, random, urllib.request, urllib.error

BASE = "https://mypins.site"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
SAMPLE = int(os.environ.get("SAMPLE", "10"))
SEED = int(os.environ.get("SEED", "1238"))
CONTROL = os.environ.get("CONTROL") == "1"
PROXY = os.environ.get("PROXY", "")


def fetch(url, timeout=25):
    op = urllib.request.build_opener(
        urllib.request.ProxyHandler({"https": PROXY, "http": PROXY}) if PROXY else urllib.request.ProxyHandler({})
    )
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "ru,en;q=0.8"})
    try:
        with op.open(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""


def sitemap_urls():
    st, body = fetch(BASE + "/sitemap.xml")
    if st != 200:
        print("SITEMAP FAIL", st)
        sys.exit(2)
    locs = re.findall(r"<loc>([^<]+)</loc>", body)
    if len(locs) < 50 and any(l.endswith(".xml") for l in locs):
        out = []
        for sm in locs:
            s2, b2 = fetch(sm)
            if s2 == 200:
                out += re.findall(r"<loc>([^<]+)</loc>", b2)
        return out
    return locs


def is_landing(u):
    p = u.replace(BASE, "")
    if any(x in p for x in ("/event/", "/blog/", "/org/", "/assets/", "/data/")):
        return False
    segs = [s for s in p.split("/") if s]
    if segs and segs[0] == "en":
        segs = segs[1:]
    return 1 <= len(segs) <= 2


def canon(html):
    m = re.search(r'<link[^>]+rel="canonical"[^>]+href="([^"]+)"', html)
    if not m:
        m = re.search(r'<link[^>]+href="([^"]+)"[^>]+rel="canonical"', html)
    return m.group(1).strip() if m else ""


def hreflangs(html):
    res = {}
    for tag in re.findall(r"<link[^>]+>", html):
        if "hreflang=" not in tag:
            continue
        h = re.search(r'hreflang="([^"]+)"', tag)
        v = re.search(r'href="([^"]+)"', tag)
        if h and v:
            res[h.group(1).lower()] = v.group(1).strip()
    return res


def norm(u):
    return u.split("#")[0].rstrip("/")


def analyse(url, smset, html):
    c = canon(html)
    h = hreflangs(html)
    if c and norm(c) == norm(url):
        cls = "SELF"
    elif c and norm(c) in smset:
        cls = "ALIAS"
    else:
        cls = "BAD"
    problems = []
    if cls == "BAD":
        problems.append("canonical пуст/вне sitemap: %r" % c[:60])
    if cls == "SELF":
        # en обязателен ТОЛЬКО если EN-двойник реально существует (200):
        # для страниц, которых нет по-английски (пустые категории), ru+x-default — норма.
        need_en = True
        if not url.startswith(BASE + "/en/"):
            twin = BASE + "/en" + url[len(BASE):].rstrip("/") + "/"
            st_twin, html_twin = fetch(twin, timeout=20)
            # EN-двойник считается настоящим только если ОН САМ себя канонизирует;
            # если его canonical ведёт на RU-страницу — это алиас (дизайн 1237), en-hreflang не нужен.
            need_en = st_twin == 200 and norm(canon(html_twin) or "x") == norm(twin)
        needs = ("ru", "en", "x-default") if need_en else ("ru", "x-default")
        for need in needs:
            if need not in h:
                problems.append("нет hreflang %s (en-двойник %s)" % (need, "есть" if need_en else "404"))
        if "ru" in h and norm(h["ru"]) != norm(url) and not url.startswith(BASE + "/en/"):
            problems.append("hreflang ru != self")
    return cls, h, problems


def selftest():
    """Контроль: analyse() обязан ловить сфабрикованные дефекты (сенсор не слепой)."""
    url = BASE + "/bali/"
    sm = set([norm(url), norm(BASE + "/bali/cinema/")])
    en = BASE + "/en/bali/"
    ok_html = ('<link rel="canonical" href="%s"><link rel="alternate" hreflang="ru" href="%s">'
               '<link rel="alternate" hreflang="en" href="%s">'
               '<link rel="alternate" hreflang="x-default" href="%s">') % (url, url, en, url)
    cases = []
    c1, _, p1 = analyse(url, sm, ok_html)
    cases.append(("ok", c1 == "SELF" and not p1))
    bad_html = '<link rel="canonical" href="https://example.com/x">'
    c2, _, p2 = analyse(url, sm, bad_html)
    cases.append(("bad-canonical", c2 == "BAD" and p2))
    nohl = '<link rel="canonical" href="%s">' % url
    c3, _, p3 = analyse(url, sm, nohl)
    cases.append(("no-hreflang", c3 == "SELF" and p3))
    alias = '<link rel="canonical" href="%s">' % (BASE + "/bali/cinema/")
    c4, _, p4 = analyse(url, sm, alias)
    cases.append(("alias", c4 == "ALIAS" and not p4))
    ok = sum(1 for _, v in cases if v)
    print("CONTROL: %d/%d PASS" % (ok, len(cases)))
    for n, v in cases:
        print("  %-14s %s" % (n, "OK" if v else "FAIL"))
    sys.exit(0 if ok == len(cases) else 1)


def main():
    if CONTROL:
        return selftest()
    urls = sitemap_urls()
    smset = set(norm(u) for u in urls)
    lands = [u for u in urls if is_landing(u)]
    ru_lands = [u for u in lands if not u.startswith(BASE + "/en/")]
    random.seed(SEED)
    sample = random.sample(ru_lands, min(SAMPLE, len(ru_lands)))
    if CONTROL:
        sample = [BASE + "/about/"] + sample  # заведомо не-посадочная с др. canonical
    print("sitemap: %d URL, посадочных %d (RU %d), выборка %d" % (len(urls), len(lands), len(ru_lands), len(sample)))

    counts = {"SELF": 0, "ALIAS": 0, "BAD": 0}
    allprob = []
    pairs_checked = 0
    pairs_bad = 0
    for u in sample:
        st, html = fetch(u)
        if st != 200 or not html:
            print("  NET %s -> %s" % (u, st))
            allprob.append((u, ["сеть/статус %s" % st]))
            continue
        cls, h, probs = analyse(u, smset, html)
        counts[cls] += 1
        line = "  %-6s %s" % (cls, u.replace(BASE, ""))
        if h:
            line += " hl=%s" % ",".join(sorted(h))
        if probs:
            line += "  !! " + "; ".join(probs)
            allprob.append((u, probs))
        print(line)
        # реципрокность только для SELF RU-страниц с парой en
        if cls == "SELF" and "en" in h and not u.startswith(BASE + "/en/"):
            en_url = h["en"]
            if norm(en_url) in smset:
                pairs_checked += 1
                st2, h2 = fetch(en_url)
                if st2 != 200:
                    pairs_bad += 1
                    print("     recip NET %s -> %s" % (en_url.replace(BASE, ""), st2))
                    allprob.append((en_url, ["EN-двойник не открылся: %s" % st2]))
                else:
                    hh = hreflangs(h2)
                    at = hh.get("ru")
                    if not at or norm(at) != norm(u):
                        pairs_bad += 1
                        print("     recip BAD ru=%r (ждали %s)" % (at, u.replace(BASE, "")))
                        allprob.append((en_url, ["hreflang ru не возвращает на %s" % u.replace(BASE, "")]))
                    else:
                        print("     recip OK")
    print("ИТОГ: SELF %d, ALIAS %d, BAD %d; пар проверено %d, нарушено %d; проблемных страниц %d"
          % (counts["SELF"], counts["ALIAS"], counts["BAD"], pairs_checked, pairs_bad, len(allprob)))
    if allprob:
        print("ВЕРДИКТ: ПРОБЛЕМЫ")
        for u, p in allprob[:12]:
            print("  - %s: %s" % (u.replace(BASE, ""), "; ".join(p)))
        sys.exit(1)
    print("ВЕРДИКТ: OK")
    sys.exit(0)


if __name__ == "__main__":
    main()
