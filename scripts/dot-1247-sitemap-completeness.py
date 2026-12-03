#!/usr/bin/env python3
"""dot-1247: ПОЛНОТА sitemap — каждая ЖИВАЯ карточка витрины обязана иметь
свою RU- и EN-страницу в sitemap прода (иначе она не индексируется).

0 запросов к базе: sitemap прода + прод-снимок data/events.json.
Классы: MISS_RU (живой карточки нет в sitemap) / MISS_EN (есть RU, нет EN).
CONTROL=1 — подставляем фейковую живую карточку, обязаны получить ровно 1 MISS_RU/1 MISS_EN.
"""
import gzip, io, json, os, sys, urllib.request, datetime

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
TMP = os.environ.get("LOCALAPPDATA", ".") + "/Temp"
SITEMAP = TMP + "/dot1247-sitemap.xml"
SNAP = TMP + "/dot1247-events.json"


def fetch(url, path, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
    open(path, "wb").write(raw)
    return raw.decode("utf-8", "replace")


def load():
    if os.path.exists(SITEMAP) and os.path.getsize(SITEMAP) > 100000:
        sm = open(SITEMAP, encoding="utf-8").read()
    else:
        sm = fetch("https://mypins.site/sitemap.xml", SITEMAP)
    if os.path.exists(SNAP) and os.path.getsize(SNAP) > 100000:
        snap = json.load(open(SNAP, encoding="utf-8"))
    else:
        snap = json.loads(fetch("https://mypins.site/data/events.json", SNAP))
    return sm, snap


def parse_sitemap(xml):
    ru, en = set(), set()
    for part in xml.split("<loc>")[1:]:
        u = part.split("</loc>", 1)[0]
        if "/event/" not in u:
            continue
        seg = u.split("/event/", 1)[1].split("/", 1)[0]
        if "/en/event/" in u:
            en.add(seg)
        else:
            ru.add(seg)
    return ru, en


def has_rule(c):
    r = c.get("recurrence")
    if not r:
        return False
    if isinstance(r, str):
        try:
            r = json.loads(r)
        except Exception:
            return False
    return isinstance(r, dict) and bool(r)


def is_live(c, today):
    end = (c.get("end_date") or "")[:10]
    start = (c.get("start_date") or "")[:10]
    day = end if end and end >= start else start
    if has_rule(c):
        return True
    return bool(day) and day >= today


def main():
    sm, snap = load()
    ru, en = parse_sitemap(sm)
    cards = snap.get("cards") or snap.get("events") or []
    today = datetime.date.today().isoformat()
    live = [c for c in cards if is_live(c, today)]

    if os.environ.get("CONTROL") == "1":
        fake = {"id": "ffffffff-0000-4000-8000-000000000000", "start_date": "2027-06-01",
                "end_date": None, "recurrence": None, "title": "CONTROL FAKE"}
        live = live + [fake]

    miss_ru = [c for c in live if c.get("id") not in ru]
    miss_en = [c for c in live if c.get("id") not in en]

    print(f"карточек в снимке: {len(cards)} (generated_at {snap.get('generated_at')}), живых: {len(live)}")
    print(f"sitemap: RU event {len(ru)}, EN event {len(en)}")
    print(f"MISS_RU (живой карточки нет в sitemap): {len(miss_ru)}")
    for c in miss_ru[:10]:
        print("  RU?", str(c.get("id"))[:8], (c.get("title_ru") or c.get("title") or "")[:55])
    print(f"MISS_EN (есть RU, нет EN): {len(miss_en)}")
    for c in miss_en[:10]:
        print("  EN?", str(c.get("id"))[:8], (c.get("title_ru") or c.get("title") or "")[:55])
    # обратная сторона: страницы в sitemap, которых нет в карте (не дефект сам по себе — архив)
    snap_ids = {c.get("id") for c in cards}
    orphan = len([x for x in ru if x not in snap_ids])
    print(f"в sitemap RU есть, в снимке нет (архив/прошлые): {orphan}")

    control = os.environ.get("CONTROL") == "1"
    if control:
        ok = len(miss_ru) == 1 and len(miss_en) == 1
        print("CONTROL:", "PASS" if ok else "FAIL")
        sys.exit(0 if ok else 9)
    sys.exit(0 if not miss_ru and not miss_en else 4)


if __name__ == "__main__":
    main()
