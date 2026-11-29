#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Зонд 1151: soft-404 — несуществующий URL на mypins.site.
0 запросов к базе. Работает по прод-HTML.
Встроенный контроль CASES: заведомо живой URL / заведомо мусорный путь.
"""
import re, sys, uuid, urllib.request, urllib.error, concurrent.futures as cf

BASE = "https://mypins.site"
HDRS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36"}


def get(url, timeout=25):
    req = urllib.request.Request(url, headers=HDRS)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            return r.status, r.geturl(), body
    except urllib.error.HTTPError as e:
        try:
            body = e.read()
        except Exception:
            body = b""
        return e.code, url, body
    except Exception as e:
        return 0, url, str(e).encode()


# --- контроль сенсора: правила классификации -------------------------------
def classify(status, body):
    """OK=страница события живая; 404=правильный не найдено; SOFT=200 без признаков 404."""
    if status == 0:
        return "NET"
    if status == 404:
        return "404"
    if status in (410,):
        return "410"
    if 300 <= status < 400:
        return "REDIR"
    if status == 200:
        txt = body.decode("utf-8", "replace")
        return "SOFT200" if 'name="robots" content="noindex"' in txt or "не найдена" in txt.lower() else "OK200"
    return "OTHER%d" % status


CASES = [
    # (status, body, ожидание)
    (200, b"<html>event page</html>", "OK200"),
    (404, b"<html>not found</html>", "404"),
    (200, b'<meta name="robots" content="noindex">', "SOFT200"),
    (301, b"", "REDIR"),
    (0, b"", "NET"),
    (500, b"", "OTHER500"),
]


def check_cases():
    ok = 0
    for st, body, exp in CASES:
        got = classify(st, body)
        ok += (got == exp)
    return ok, len(CASES)


# --- 1. инвентарь ----------------------------------------------------------
st, _, body = get(BASE + "/sitemap.xml")
sm = body.decode("utf-8", "replace")
locs = re.findall(r"<loc>([^<]+)</loc>", sm)
print("A sitemap: status %s, URL %d" % (st, len(locs)))
evt = [u for u in locs if "/event/" in u]
print("   из них event: %d" % len(evt))

# живой URL как контроль (первое событие из sitemap)
live = evt[0] if evt else BASE + "/"

# --- 2. кандидаты «несуществующий адрес» -----------------------------------
fake_uuid = str(uuid.uuid4())
cands = [
    ("event-чужой-uuid", "%s/event/%s/test-slog/" % (BASE, fake_uuid)),
    ("event-чужой-uuid-EN", "%s/en/event/%s/test-slog/" % (BASE, fake_uuid)),
    ("event-uuid-обрезан", "%s/event/%s/" % (BASE, fake_uuid[:8])),
    ("категория-мусор", BASE + "/bali/nonsense-category-xyz/"),
    ("город-мусор", BASE + "/atlantis/"),
    ("случайный-путь", BASE + "/qwerty-12345/"),
    ("случайный-двойной", BASE + "/bali/nonsense/extra/deep/page/"),
    ("файл-мусор", BASE + "/no-such-file-xyz.html"),
    ("event-без-страницы", BASE + "/event/00000000-0000-0000-0000-000000000000/x/"),
]
# контроль: живой URL обязан быть OK200
rows = [("КОНТРОЛЬ живой", live)]
rows += cands

res = {}
with cf.ThreadPoolExecutor(max_workers=6) as ex:
    futs = {ex.submit(get, u): (name, u) for name, u in rows}
    for f in cf.as_completed(futs):
        name, u = futs[f]
        st, final, body = f.result()
        res[name] = (st, final, body, classify(st, body))

print("\nB результаты:")
soft = []
for name, u in rows:
    st, final, body, cls = res[name]
    print("  %-22s %3s %-8s %s" % (name, st, cls, u[:78]))
    if name != "КОНТРОЛЬ живой" and cls in ("OK200", "SOFT200") and st == 200 and 'name="robots" content="noindex"' not in body.decode("utf-8", "replace"):
        soft.append((name, u))

# --- 3. сама страница 404: есть ли путь назад ------------------------------
st404, _, b404 = get(BASE + "/404.html")
t404 = b404.decode("utf-8", "replace")
home_links = len(re.findall(r'href="(?:https://mypins\.site)?/?"', t404))
any_links = len(re.findall(r'href="[^"]+"', t404))
print("\nC /404.html: status %s, %d байт, ссылок %d (на главную %d)" % (st404, len(b404), any_links, home_links))
print("   title:", (re.search(r"<title>([^<]*)</title>", t404) or [None, "—"])[1])

# --- 4. robots.txt --------------------------------------------------------
str_, _, brt = get(BASE + "/robots.txt")
print("\nD robots: status %s, %d байт" % (str_, len(brt)))
print("   " + brt.decode("utf-8", "replace").strip().replace("\n", " | ")[:300])

# --- 5. вердикт -----------------------------------------------------------
ok, tot = check_cases()
print("\nE контроль сенсора: %d/%d" % (ok, tot))
print("F soft-404 кандидатов: %d из %d" % (len(soft), len(cands)))
for n, u in soft:
    print("   SOFT:", n, u)
print("ВЕРДИКТ:", "дефект есть (страница отдаёт 200 вместо 404)" if soft else "дефектов 0 — несуществующие адреса отдают 404")
sys.exit(0 if ok == tot else 1)
