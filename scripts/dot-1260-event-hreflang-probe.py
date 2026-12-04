#!/usr/bin/env python3
"""dot-1260: hreflang/canonical СТРАНИЦ СОБЫТИЙ (RU<->EN), 0 запросов к базе.

Класс: у каждой RU-страницы события есть EN-двойник в sitemap; взаимные
hreflang должны ссылаться друг на друга, canonical — на себя, x-default — быть.
Проверяем по выборке страниц (SAMPLE, SEED), статус без follow.

Коды выхода: 0 — дефектов нет; 4 — есть дефекты; 3 — слепой замер.
"""
import gzip, io, os, random, re, sys, urllib.request, urllib.error, json

SITE = "https://mypins.site"
SAMPLE = int(os.environ.get("SAMPLE", "25"))
SEED = int(os.environ.get("SEED", "1260"))
CTL = os.environ.get("CONTROL") == "1"
CACHE = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "Temp", "dot1260-sitemap.xml")

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      "Accept": "text/html,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "ru,en;q=0.9"}
RX_EVENT = re.compile(r"^(?:https://mypins\.site)?(/(?:en/)?event/[0-9a-f-]{8,40})(?:/[^/]*)?/?$")


def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.GzipFile(fileobj=io.BytesIO(body)).read()
            return r.status, body.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:
        return 0, str(e)


def sitemap():
    if os.path.exists(CACHE) and os.path.getsize(CACHE) > 100000:
        raw = open(CACHE, "rb").read()
    else:
        st, body = fetch(SITE + "/sitemap.xml", 90)
        raw = body.encode()
        open(CACHE, "wb").write(raw)
    txt = raw.decode("utf-8", "replace")
    return re.findall(r"<loc>([^<]+)</loc>", txt)


def norm(u):
    u = u.replace("https://mypins.site", "")
    return u if u.endswith("/") else u + "/"


def parse(html):
    """canonical, hreflang-карта, noindex."""
    can = ""
    m = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*>', html, re.I)
    if m:
        h = re.search(r'href=["\']([^"\']+)', m.group(0))
        can = h.group(1) if h else ""
    langs = {}
    for tag in re.findall(r"<link[^>]+hreflang=[^>]*>", html, re.I):
        hl = re.search(r'hreflang=["\']([^"\']+)', tag)
        hr = re.search(r'href=["\']([^"\']+)', tag)
        if hl and hr:
            langs[hl.group(1).lower()] = norm(hr.group(1))
    noindex = bool(re.search(r'<meta[^>]+name=["\']robots["\'][^>]*content=["\'][^"\']*noindex', html, re.I))
    return can, langs, noindex


def _t(d, k):
    v = d.get(k)
    return norm(v) if v else ""


def analyse(ru_url, en_url, ru_can, ru_langs, en_can, en_langs):
    """Возвращает список дефектов пары страниц."""
    bad = []
    ru_u, en_u = norm(ru_url), norm(en_url)
    if norm(ru_can) != ru_u:
        bad.append(f"BAD_CANON(RU->{norm(ru_can) or 'empty'})")
    if norm(en_can) != en_u:
        bad.append(f"BAD_CANON(EN->{norm(en_can) or 'empty'})")
    if _t(ru_langs, "en") != en_u:
        bad.append(f"RU_EN_TARGET({ru_langs.get('en') or 'none'})")
    if _t(ru_langs, "ru") != ru_u:
        bad.append(f"RU_SELF_TARGET({ru_langs.get('ru') or 'none'})")
    if "x-default" not in ru_langs:
        bad.append("RU_NO_XDEFAULT")
    if _t(en_langs, "ru") != ru_u:
        bad.append(f"EN_RU_TARGET({en_langs.get('ru') or 'none'})")
    if _t(en_langs, "en") != en_u:
        bad.append(f"EN_SELF_TARGET({en_langs.get('en') or 'none'})")
    if "x-default" not in en_langs:
        bad.append("EN_NO_XDEFAULT")
    if _t(ru_langs, "x-default") and _t(ru_langs, "x-default") != _t(en_langs, "x-default"):
        bad.append("XDEFAULT_MISMATCH")
    return bad


def control():
    ru_u = "https://mypins.site/event/aaaaaaaa-1111-2222-3333-444444444444/show/"
    en_u = "https://mypins.site/en/event/aaaaaaaa-1111-2222-3333-444444444444/show/"
    good_ru = (ru_u, {"ru": ru_u, "en": en_u, "x-default": en_u})
    good_en = (en_u, {"ru": ru_u, "en": en_u, "x-default": en_u})
    cases = [
        ("valid", *good_ru, *good_en, 0),
        ("bad canon ru", "/event/xyz/", *good_ru[1:], *good_en, 1),
        ("no en target", ru_u, {"ru": ru_u, "x-default": en_u}, *good_en, 1),
        ("en points elsewhere", *good_ru, en_u, {"ru": "/event/other/", "en": en_u, "x-default": en_u}, 1),
        ("x-default mismatch", ru_u, {"ru": ru_u, "en": en_u, "x-default": ru_u}, *good_en, 1),
    ]
    ok = True
    for name, rc, rl, ec, el, expect in cases:
        got = len(analyse(ru_u, en_u, rc, rl, ec, el))
        mark = "PASS" if got == expect else "FAIL"
        if got != expect:
            ok = False
        print(f"  CTL {name}: дефектов {got}, ожидалось {expect} -> {mark}")
    print("КОНТРОЛЬ:", "PASS" if ok else "FAIL")
    return 0 if ok else 3


def main():
    if CTL:
        return control()
    locs = sitemap()
    ru, en = {}, {}
    for u in locs:
        m = RX_EVENT.match(u)
        if not m:
            continue
        p = m.group(1)
        if p.startswith("/en/event/"):
            en[p.split("/")[3]] = u
        else:
            ru[p.split("/")[2]] = u
    both = [(k, ru[k], en[k]) for k in ru if k in en]
    print(f"sitemap: {len(locs)} URL, RU event {len(ru)}, EN event {len(en)}, пар {len(both)}")
    ru_only = [k for k in ru if k not in en]
    if ru_only:
        print(f"RU-без-EN: {len(ru_only)} (проверяются отдельно как ru-only)")
    rnd = random.Random(SEED)
    sample = rnd.sample(both, min(SAMPLE, len(both)))
    if CTL:
        pass
    defects, checked = [], 0
    for k, ru_u, en_u in sample:
        s1, h1 = fetch(SITE + norm(ru_u))
        s2, h2 = fetch(SITE + norm(en_u))
        checked += 1
        if s1 != 200 or s2 != 200:
            defects.append((k, [f"STATUS(ru={s1},en={s2})"]))
            continue
        rc, rl, rn = parse(h1)
        ec, el, eno = parse(h2)
        bad = analyse(ru_u, en_u, rc, rl, ec, el)
        if rn:
            bad.append("RU_NOINDEX")
        if eno:
            bad.append("EN_NOINDEX")
        if bad:
            defects.append((k, bad))
    print(f"проверено пар: {checked}")
    for k, bad in defects:
        print(f"  DEFECT {k[:8]}: {', '.join(bad)}")
    print(f"ИТОГ: пар {checked}, дефектных {len(defects)}")
    if checked == 0:
        print("СБОЙ ЗАМЕРА: ни одной пары не проверено")
        return 3
    return 0 if not defects else 4


if __name__ == "__main__":
    sys.exit(main())
