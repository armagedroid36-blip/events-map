"""dot-1192: доля ПРОШЕДШИХ событий в sitemap и их индексируемость.
0 запросов к базе: sitemap прода + локальный снимок public/data/events.json + HTML.
Классы: PAST_INDEXABLE (200, self-canonical, нет noindex), PAST_NOINDEX, PAST_ALIAS (canonical != self).
"""
import json, re, sys, urllib.request, datetime as dt

SITEMAP = "https://mypins.site/sitemap.xml"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
EV = re.compile(r"https://mypins\.site/(en/)?event/([0-9a-f]{8})[0-9a-f-]{28}/([a-z0-9-]+)/$")


def get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            import gzip
            data = gzip.decompress(data)
        return r.getcode(), data.decode("utf-8", "ignore")


def main():
    code, xml = get(SITEMAP)
    urls = re.findall(r"<loc>([^<]+)</loc>", xml)
    print(f"sitemap status={code} urls={len(urls)}")

    snap = json.load(open("public/data/events.json", encoding="utf-8"))
    rows = snap if isinstance(snap, list) else (snap.get("cards") or snap.get("events") or snap.get("data") or [])
    today = "2026-12-01"
    byid = {}
    for r in rows:
        i = (r.get("id") or "")[:8]
        if i:
            byid[i] = r

    def last_day(r):
        return (r.get("end_date") or r.get("start_date") or "")[:10]

    ev = []
    for u in urls:
        m = EV.search(u)
        if m:
            ev.append((u, m.group(2), bool(m.group(1))))
    ru = [e for e in ev if not e[2]]
    en = [e for e in ev if e[2]]
    print(f"event-URL: {len(ev)} (RU {len(ru)}, EN {len(en)})")

    # классификация по снимку
    known = [(u, i) for u, i, _ in ru if i in byid]
    past = [(u, i) for u, i in known if last_day(byid[i]) and last_day(byid[i]) < today and not byid[i].get("recurrence")]
    fut = [(u, i) for u, i in known if last_day(byid[i]) and last_day(byid[i]) >= today]
    unknown = [u for u, i, _ in ru if i not in byid]
    print(f"снимок {len(rows)}; RU event в снимке {len(known)}; прошедших(не-серия) {len(past)}; будущих {len(fut)}; нет в снимке {len(unknown)}")

    # выборка
    past_s = past[:: max(1, len(past) // 20)][:20]
    fut_s = fut[:: max(1, len(fut) // 10)][:10]
    res = {"PAST_INDEXABLE": [], "PAST_NOINDEX": [], "PAST_ALIAS": [], "PAST_ERR": [],
           "FUT_INDEXABLE": 0, "FUT_NOINDEX": 0, "FUT_ALIAS": 0, "FUT_ERR": []}
    for u, _ in past_s:
        try:
            c, html = get(u)
        except Exception as e:
            res["PAST_ERR"].append((u, str(e)[:60])); continue
        canon = re.search(r'<link[^>]+rel="canonical"[^>]+href="([^"]+)"', html)
        canon = canon.group(1) if canon else ""
        noindex = re.search(r'<meta[^>]+name="robots"[^>]+content="([^"]*)"', html, re.I)
        noindex = "noindex" in (noindex.group(1) if noindex else "")
        if canon and canon.rstrip("/") != u.rstrip("/"):
            res["PAST_ALIAS"].append(u)
        elif noindex:
            res["PAST_NOINDEX"].append(u)
        else:
            res["PAST_INDEXABLE"].append(u)
    for u, _ in fut_s:
        try:
            c, html = get(u)
        except Exception as e:
            res["FUT_ERR"].append((u, str(e)[:60])); continue
        canon = re.search(r'<link[^>]+rel="canonical"[^>]+href="([^"]+)"', html)
        canon = canon.group(1) if canon else ""
        if canon and canon.rstrip("/") != u.rstrip("/"):
            res["FUT_ALIAS"] += 1
        elif 'name="robots"' in html and "noindex" in html.lower():
            res["FUT_NOINDEX"] += 1
        else:
            res["FUT_INDEXABLE"] += 1

    print(f"PAST выборка {len(past_s)}: indexable {len(res['PAST_INDEXABLE'])}, noindex {len(res['PAST_NOINDEX'])}, alias {len(res['PAST_ALIAS'])}, err {len(res['PAST_ERR'])}")
    print(f"FUT контроль {len(fut_s)}: indexable {res['FUT_INDEXABLE']}, noindex {res['FUT_NOINDEX']}, alias {res['FUT_ALIAS']}, err {len(res['FUT_ERR'])}")
    for k in ("PAST_ERR", "FUT_ERR"):
        if res[k]:
            print(k, res[k][:3])
    if res["PAST_ALIAS"]:
        print("примеры alias:", res["PAST_ALIAS"][:2])


if __name__ == "__main__":
    main()
