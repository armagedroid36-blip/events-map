#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сенсор 1239: валидность структурированной разметки страниц событий.

0 запросов к базе: sitemap прода -> выборка RU /event/ URL -> HTML -> все блоки
<script type="application/ld+json"> -> разбор и проверка узла Event.

Классы страницы:
  NO_JSONLD        — на странице нет ни одного ld+json
  BAD_JSON         — блок не парсится как JSON (битая разметка = Google её выкидывает)
  NO_EVENT         — JSON есть, но узла @type Event нет
  FIELD:*          — у узла Event пустое/битое обязательное поле:
                     NAME, START_DATE, DATE_FORMAT, END_BEFORE_START, LOCATION, URL
Информационно (не дефект): BreadcrumbList есть/нет, image есть/нет.

CONTROL=1 — проверяет саму функцию validate() на сфабрикованных страницах
(валидная, битый JSON, нет startDate, endDate<startDate) и падает, если
датчик слепой.
"""
import os
import re
import sys
import json
import random
import datetime
import urllib.request
import urllib.error

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124 Safari/537.36")
SAMPLE = int(os.environ.get("SAMPLE", "25"))
SEED = int(os.environ.get("SEED", "1239"))
CONTROL = os.environ.get("CONTROL") == "1"

LD_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.S | re.I)


def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "ru,en;q=0.8",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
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


def parse_date(v):
    """-> (datetime, has_time) или (None, False)."""
    if not isinstance(v, str) or not v.strip():
        return None, False
    s = v.strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", s)
    if m:
        try:
            return datetime.datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))), False
        except Exception:
            return None, False
    try:
        return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")), True
    except Exception:
        return None, False


def snapshot_map():
    """id -> карточка снимка витрины (для отделения прошедших страниц от дефектов)."""
    st, body = fetch(BASE + "/data/events.json")
    if st != 200:
        return {}
    try:
        d = json.loads(body)
    except Exception:
        return {}
    cards = d.get("cards") if isinstance(d, dict) else d
    out = {}
    if isinstance(cards, list):
        for c in cards:
            if isinstance(c, dict) and c.get("id"):
                out[c["id"]] = c
    return out


def page_state(url, snap, html=""):
    """'past' | 'active' | 'unknown'. Приоритет — маркер самой страницы."""
    if 'class="event-past"' in html or "Событие прошло" in html:
        return "past"
    m = re.search(r"/event/([0-9a-f-]{36})", url)
    if not m:
        return "unknown"
    c = snap.get(m.group(1))
    if not c:
        return "unknown"
    sd = c.get("start_date")
    if not sd:
        return "unknown"
    try:
        d = datetime.date.fromisoformat(str(sd)[:10])
    except Exception:
        return "unknown"
    rec = c.get("recurrence")
    has_rec = isinstance(rec, dict) and bool(rec)
    if d < datetime.date.today() and not has_rec:
        return "past"
    return "active"


def nodes_of(obj):
    """Разворачивает блок ld+json в плоский список узлов."""
    if isinstance(obj, list):
        out = []
        for o in obj:
            out += nodes_of(o)
        return out
    if not isinstance(obj, dict):
        return []
    out = [obj]
    for key in ("@graph", "itemListElement", "mainEntity", "item"):
        if key in obj:
            val = obj[key]
            if key == "itemListElement" and isinstance(val, list):
                for el in val:
                    if isinstance(el, dict) and "item" in el:
                        out += nodes_of(el["item"])
            else:
                out += nodes_of(val)
    return out


def is_type(node, name):
    t = node.get("@type")
    if isinstance(t, str):
        return t.lower() == name.lower()
    if isinstance(t, list):
        return any(isinstance(x, str) and x.lower() == name.lower() for x in t)
    return False


def validate(html, state="unknown"):
    """Возвращает (класс, список проблем, инфо-словарь)."""
    blocks = LD_RE.findall(html)
    info = {"breadcrumb": False, "image": False, "event_nodes": 0}
    if not blocks:
        return "NO_JSONLD", ["нет блоков ld+json"], info

    nodes = []
    bad = 0
    for raw in blocks:
        txt = raw.strip()
        try:
            nodes += nodes_of(json.loads(txt))
        except Exception:
            bad += 1
    if bad and not nodes:
        return "BAD_JSON", ["%d блок(ов) не парсится" % bad], info
    problems = []
    if bad:
        problems.append("%d блок(ов) с битым JSON" % bad)

    for n in nodes:
        if is_type(n, "BreadcrumbList"):
            info["breadcrumb"] = True

    events = [n for n in nodes if is_type(n, "Event")]
    info["event_nodes"] = len(events)
    if not events:
        # Прошедшие страницы Event-разметку не печатают по дизайну (замер 1219):
        # это не дефект, а состояние карточки — отделяем по снимку витрины.
        if state == "past":
            return "NO_EVENT_PAST", [], info
        problems.append("нет узла @type Event")
        return ("NO_EVENT" if state != "unknown" else "NO_EVENT_UNKNOWN"), problems, info

    for ev in events:
        name = ev.get("name")
        if not isinstance(name, str) or not name.strip():
            problems.append("FIELD:NAME — пустое название")
        sd, sd_t = parse_date(ev.get("startDate"))
        if not ev.get("startDate"):
            problems.append("FIELD:START_DATE — нет startDate")
        elif sd is None:
            problems.append("FIELD:DATE_FORMAT — startDate=%r" % ev.get("startDate"))
        ed_raw = ev.get("endDate")
        if ed_raw:
            ed, ed_t = parse_date(ed_raw)
            if ed is None:
                problems.append("FIELD:DATE_FORMAT — endDate=%r" % ed_raw)
            elif sd is not None:
                # endDate без времени = «весь день», сравнивать по датам:
                # 2026-12-09 не раньше 2026-12-09T23:00
                if ed_t and sd_t:
                    try:
                        before = ed < sd
                    except TypeError:
                        before = ed.replace(tzinfo=None) < sd.replace(tzinfo=None)
                else:
                    before = ed.date() < sd.date()
                if before:
                    problems.append("FIELD:END_BEFORE_START — %s < %s" % (ed_raw, ev.get("startDate")))
        loc = ev.get("location")
        loc_ok = False
        if isinstance(loc, dict):
            ln = loc.get("name")
            addr = loc.get("address")
            if isinstance(ln, str) and ln.strip():
                loc_ok = True
            elif isinstance(addr, str) and addr.strip():
                loc_ok = True
            elif isinstance(addr, dict) and any(
                    isinstance(v, str) and v.strip() for v in addr.values()):
                loc_ok = True
        if not loc_ok:
            problems.append("FIELD:LOCATION — пустая площадка")
        url = ev.get("url")
        if url is not None and (not isinstance(url, str) or not url.startswith("http")):
            problems.append("FIELD:URL — не абсолютный url")
        if ev.get("image"):
            info["image"] = True

    if not problems:
        return "OK", [], info
    return "FIELD", problems, info


def self_test():
    good = """<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event",
    "name":"Тест","startDate":"2026-12-10T19:00:00+03:00",
    "location":{"@type":"Place","name":"Зал"},"url":"https://mypins.site/event/x/"}</script>"""
    broken = """<script type="application/ld+json">{"@type":"Event", name:}</script>"""
    nostart = """<script type="application/ld+json">{"@type":"Event","name":"X",
    "location":{"name":"Зал"}}</script>"""
    endbefore = """<script type="application/ld+json">{"@type":"Event","name":"X",
    "startDate":"2026-12-10","endDate":"2026-12-09","location":{"name":"Зал"}}</script>"""
    cases = [
        ("good", good, "OK", None),
        ("broken", broken, "BAD_JSON", None),
        ("nostart", nostart, "FIELD", "START_DATE"),
        ("endbefore", endbefore, "FIELD", "END_BEFORE_START"),
    ]
    fails = 0
    for label, html, exp_cls, exp_marker in cases:
        cls, probs, _ = validate(html)
        ok = cls == exp_cls and (exp_marker is None or any(exp_marker in p for p in probs))
        if not ok:
            fails += 1
            print("CONTROL FAIL %s: class=%s probs=%s" % (label, cls, probs))
    print("CONTROL: %d/%d PASS" % (len(cases) - fails, len(cases)))
    return 0 if fails == 0 else 1


def main():
    if CONTROL:
        sys.exit(self_test())

    urls = sitemap_urls()
    ev = [u for u in urls if "/event/" in u and "/en/" not in u]
    print("sitemap: %d URL, RU event: %d" % (len(urls), len(ev)))
    if not ev:
        print("СБОЙ ЗАМЕРА: событийных URL нет")
        sys.exit(3)
    rnd = random.Random(SEED)
    sample = rnd.sample(ev, min(SAMPLE, len(ev)))
    snap = snapshot_map()
    print("снимок витрины: %d карточек" % len(snap))

    counts = {}
    problems_all = []
    no_img = 0
    no_crumb = 0
    checked = 0
    for u in sample:
        st, html = fetch(u)
        if st != 200:
            counts["NET%d" % st] = counts.get("NET%d" % st, 0) + 1
            problems_all.append((u, ["статус %s" % st]))
            continue
        checked += 1
        state = page_state(u, snap, html)
        cls, probs, info = validate(html, state)
        counts[cls] = counts.get(cls, 0) + 1
        if not info["image"]:
            no_img += 1
        if not info["breadcrumb"]:
            no_crumb += 1
        if probs:
            problems_all.append((u, ["[%s] %s" % (state, p) for p in probs]))

    print("проверено страниц: %d (выборка %d, seed %d)" % (checked, len(sample), SEED))
    print("классы: " + ", ".join("%s=%d" % (k, v) for k, v in sorted(counts.items())))
    print("без image: %d, без BreadcrumbList: %d" % (no_img, no_crumb))
    for u, probs in problems_all[:15]:
        print("  %s -> %s" % (u.replace(BASE, ""), "; ".join(probs)))
    bad = sum(v for k, v in counts.items() if k in ("BAD_JSON", "NO_EVENT", "NO_JSONLD", "FIELD"))
    net = sum(v for k, v in counts.items() if k.startswith("NET"))
    print("ВЕРДИКТ: дефектов разметки %d, сетевых %d" % (bad, net))
    sys.exit(0 if bad == 0 else 1)


if __name__ == "__main__":
    main()
