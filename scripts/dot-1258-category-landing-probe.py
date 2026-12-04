#!/usr/bin/env python3
"""dot-1258: посадочные «город/категория» показывают только СВОЮ категорию?

0 запросов к базе: прод-снимок data/events.json (id -> category_id) + sitemap прода.
Классы: BAD_STATUS, ALL_WRONG (страница целиком чужие категории), WRONG (часть ссылок).
SAMPLE=N — выборка, SEED, CTL=1 — контроль (подставленная страница чужой категории).
"""
import json, re, os, random, urllib.request

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}
TMP = os.environ.get("TEMP") or "/tmp"


def get(url, binary=False):
    for _ in range(2):
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=25)
            body = r.read()
            return r.status, (body if binary else body.decode("utf-8", "replace"))
        except Exception as e:
            err = str(e)
    return 0, err


def main():
    st, raw = get("https://mypins.site/data/events.json", binary=True)
    if st != 200:
        print(f"СБОЙ ЗАМЕРА: снимок {st}")
        raise SystemExit(3)
    snap = json.loads(raw)
    st, sm = get("https://mypins.site/sitemap.xml")
    if st != 200:
        print(f"СБОЙ ЗАМЕРА: sitemap {st}")
        raise SystemExit(3)
    cat = {c["id"] for c in snap["categories"]}
    byid = {c["id"][:8]: c for c in snap["cards"]}
    pages = []
    for u in re.findall(r"<loc>(.*?)</loc>", sm):
        m = re.match(r"https://mypins\.site/([a-z\-]+)/([a-z\-]+)/$", u)
        if m and m.group(2) in cat:
            pages.append((u, m.group(2)))
    if os.environ.get("SAMPLE"):
        random.seed(int(os.environ.get("SEED", "1258")))
        pages = random.sample(pages, min(int(os.environ["SAMPLE"]), len(pages)))
    if os.environ.get("CTL"):
        pages.insert(0, ("https://mypins.site/nicosia/concert/", "sport"))
    print(f"посадочных город/категория: {len(pages)} (снимок {snap.get('generated_at')}, карточек {len(snap['cards'])})")
    links = 0
    bad = []
    for u, c in pages:
        st, html = get(u)
        if st != 200:
            bad.append((u, f"BAD_STATUS {st}"))
            continue
        ids = list(dict.fromkeys(re.findall(r"/event/([0-9a-f]{8})[0-9a-f\-]*/", html)))
        links += len(ids)
        if not ids:
            print(f"  EMPTY {u}")
            continue
        wrong = [i for i in ids if i in byid and byid[i].get("category_id") != c]
        if wrong and len(wrong) == len(ids):
            bad.append((u, f"ALL_WRONG {len(wrong)}/{len(ids)}"))
        elif wrong:
            print(f"  ~ {u}: {len(wrong)}/{len(ids)} чужой категории")
        else:
            print(f"  OK {u}: {len(ids)}")
    print(f"ссылок на события всего: {links}")
    print(f"ПРОБЛЕМ: {len(bad)}")
    for p in bad:
        print("  BAD", p)
    raise SystemExit(4 if bad else 0)


main()
