# -*- coding: utf-8 -*-
"""Сенсор страниц /today/ и /this-week/: ссылки на события обязаны попадать в окно.
0 запросов к базе: снимок витрины + sitemap. CONTROL=1 подмешивает страницу с чужим событием.
"""
import json, os, re, sys, urllib.request, urllib.error
from datetime import date, timedelta
from concurrent.futures import ThreadPoolExecutor

SITE = "https://mypins.site"
TODAY = date(2026, 12, 4)
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) hermes-dot-events/1.0"}
CTL = os.environ.get("CONTROL") == "1"
TMP = os.environ.get("LOCALAPPDATA", "C:/Users/armag/AppData/Local") + "/Temp"


def get(url, follow=False):
    class NR(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    op = urllib.request.build_opener() if follow else urllib.request.build_opener(NR)
    req = urllib.request.Request(url, headers=UA)
    try:
        with op.open(req, timeout=35) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:
        return 0, str(e)


def snap():
    for u in (SITE + "/data/events-full.json", SITE + "/data/events.json"):
        st, body = get(u, True)
        if st == 200 and body.strip().startswith("{"):
            d = json.loads(body)
            cards = d.get("cards") or d.get("events") or []
            return {str(c.get("id", ""))[:8]: c for c in cards}, d.get("generated_at")
    return {}, None


def next_occ(ev, today):
    """Логика src/lib/recurrence.ts: ближайшее вхождение >= today."""
    sd = str(ev.get("start_date") or "")[:10]
    rec = ev.get("recurrence") or None
    if not isinstance(rec, dict):
        rec = None
    if not sd:
        return None
    try:
        d0 = date(*map(int, sd.split("-")))
    except Exception:
        return None
    if not rec:
        return d0 if d0 >= today else None
    freq = rec.get("freq")
    if freq == "daily":
        return today if d0 <= today else d0
    if freq == "weekly":
        days = [int(x) for x in (rec.get("days") or []) if str(x).isdigit()]
        if not days:
            return d0 if d0 >= today else None
        for i in range(0, 15):
            d = today + timedelta(days=i)
            if d.isoweekday() in days and d >= d0:
                return d
        return None
    return d0 if d0 >= today else None


def in_today(ev, today):
    sd, ed = str(ev.get("start_date") or "")[:10], str(ev.get("end_date") or "")[:10]
    if not ev.get("recurrence") and ed and ed > sd and sd < today.isoformat() and ed >= today.isoformat():
        return True  # многодневное, идёт сейчас
    return next_occ(ev, today) == today


def in_week(ev, today, end):
    sd, ed = str(ev.get("start_date") or "")[:10], str(ev.get("end_date") or "")[:10]
    if not ev.get("recurrence") and ed and ed > sd:
        return not (ed < today.isoformat() or sd > end.isoformat())
    for i in range(0, 8):
        d = today + timedelta(days=i)
        if d > end:
            break
        if next_occ(ev, d) == d:
            return True
    return False


def check(url, byid):
    st, html = get(url)
    if st == 0:
        return (url, "NET", 0, [])
    if st != 200:
        return (url, "STATUS:%d" % st, 0, [])
    return analyse(url, html, byid)


def analyse(url, html, byid):
    m = re.search(r'<link rel="canonical" href="([^"]+)"', html)
    canon = m.group(1) if m else ""
    noindex = "noindex" in html[:8000].lower()
    # Блок «Ближайшие 7 дней» — ДРУГОЕ окно (завтра..+6): в проверку дня не входит.
    cut = len(html)
    for h in ("Ближайшие", "Next 7 days", "Upcoming"):
        i = html.find(h)
        if i > 0:
            cut = min(cut, i)
    head = html[:cut]
    links = re.findall(r'href="(?:/en)?/event/([0-9a-f]{8})[^"]*"', head)
    uniq = sorted(set(links))
    week = url.rstrip("/").endswith("this-week")
    end = TODAY + timedelta(days=6)
    bad, miss = [], []
    for k in uniq:
        ev = byid.get(k)
        if ev is None:
            miss.append(k)
            continue
        if not (in_week(ev, TODAY, end) if week else in_today(ev, TODAY)):
            bad.append("%s(%s..%s)" % (k, str(ev.get("start_date"))[:10], str(ev.get("end_date"))[:10]))
    tag = "SELF" if canon.rstrip("/") == url.rstrip("/") else "CANON:" + canon
    cls = []
    if not tag.startswith("SELF"):
        cls.append("CANON")
    if noindex:
        cls.append("NOINDEX")
    if not uniq:
        cls.append("EMPTY")
    if uniq and len(miss) == len(uniq):
        cls.append("UNKNOWN_ALL")
    if bad:
        cls.append("OUT_OF_WINDOW:%d" % len(bad))
    return (url, ",".join(cls) if cls else "OK", len(uniq), bad + ["MISS:" + x for x in miss][:5])


def self_test(byid):
    """Контроль: синтетическая страница /today/ с событием ЗАВТРА в списке дня."""
    loc = "2026-12-04"
    ok_ev = next(((k, v) for k, v in byid.items() if in_today(v, TODAY)), None)
    bad_ev = next(((k, v) for k, v in byid.items()
                   if str(v.get("start_date"))[:10] == "2026-12-05" and not v.get("recurrence")), None)
    if not ok_ev or not bad_ev:
        print("SELF: нет материала для контроля")
        return 3
    def page(links, title="События сегодня", canon="https://mypins.site/bali/today/"):
        body = "".join('<li><a href="/event/%s-x/">t</a></li>' % k for k in links)
        return ('<html><head><link rel="canonical" href="' + canon + '"></head>'
                '<body><h1>%s</h1><ul>%s</ul><h2>Ближайшие 7 дней</h2><ul></ul></body></html>' % (title, body))
    clean = analyse(SITE + "/bali/today/", page([ok_ev[0]]), byid)
    dirty = analyse(SITE + "/bali/today/", page([ok_ev[0], bad_ev[0]]), byid)
    en_dirty = analyse(SITE + "/en/bali/today/", page([bad_ev[0]], "Events today", "https://mypins.site/en/bali/today/"), byid)
    print("SELF чистая:", clean[1], "| грязная:", dirty[1], "| EN грязная:", en_dirty[1])
    good = clean[1] == "OK" and dirty[1].startswith("OUT_OF_WINDOW") and en_dirty[1].startswith("OUT_OF_WINDOW")
    print("SELF:", "PASS" if good else "FAIL")
    return 0 if good else 4


def main():
    if os.environ.get("SELF") == "1":
        b, _ = snap()
        return self_test(b) if b else 3
    byid, gen = snap()
    if not byid:
        print("СБОЙ ЗАМЕРА: снимок не прочитан")
        return 3
    print("снимок: %s, карточек %d" % (gen, len(byid)))
    urls = [u.strip() for u in open(TMP + "/dot1259-urls.txt", encoding="utf-8")]
    targets = [u for u in urls if re.search(r"/(today|this-week)/$", u)]
    if CTL:
        targets = targets[:3] + [SITE + "/bali/this-week/"]
    print("страниц: %d" % len(targets))
    with ThreadPoolExecutor(max_workers=8) as ex:
        res = list(ex.map(lambda u: check(u, byid), targets))
    problems = 0
    for url, cls, n, det in res:
        if cls != "OK":
            problems += 1
        print("%-6s %-58s n=%-3d %s" % (cls, url.replace(SITE, ""), n, " ".join(det)))
    print("ИТОГ: страниц %d, проблем %d" % (len(res), problems))
    if CTL:
        print("КОНТРОЛЬ:", "PASS" if problems else "FAIL (сенсор слеп)")
    return 4 if problems else 0


sys.exit(main())
