#!/usr/bin/env python3
# Класс: блок «Другие даты серии» на странице события.
# Вопрос: ведут ли ссылки блока на ДРУГИЕ ДАТЫ ТОГО ЖЕ события (та же серия/название),
# живы ли они (200), нет ли ссылки на саму себя и чужих карточек.
# 0 запросов к базе: снимок витрины + sitemap.
import json, re, sys, os, random, urllib.request

SITE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"}
CTL = os.environ.get("CONTROL") == "1"
SAMPLE = int(os.environ.get("SAMPLE", "15"))
SEED = int(os.environ.get("SEED", "1273"))

def get(url, t=25, code=False):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=t) as f:
            body = f.read().decode("utf-8", "replace")
            return (getattr(f, "status", 200), body) if code else body
    except Exception as e:
        st = getattr(e, "code", 0)
        return (st, "") if code else ""

def norm(s):
    s = (s or "").lower()
    s = re.sub(r"&[a-z#0-9]+;", " ", s)
    s = re.sub(r"[^0-9a-zа-яё]+", " ", s)
    return " ".join(s.split())

def main():
    sm = get(SITE + "/sitemap.xml")
    if not sm:
        print("СБОЙ: sitemap пуст"); return 3
    urls = re.findall(r"<loc>([^<]+)</loc>", sm)
    ru_ev = [u for u in urls if re.search(r"/event/[0-9a-f]{8}-", u) and "/en/" not in u]
    print(f"sitemap {len(urls)} URL, RU event {len(ru_ev)}")

    snap = None
    for p in ("/data/events-full.json", "/data/events.json"):
        raw = get(SITE + p, 40)
        if raw:
            try:
                d = json.loads(raw)
                cards = d.get("cards") or d.get("events") or []
                if cards:
                    snap = {}
                    for c in cards:
                        cid = (c.get("id") or "")[:8]
                        if cid:
                            snap[cid] = c
                    print(f"снимок {p}: карточек {len(cards)}, generated_at {d.get('generated_at')}")
                    break
            except Exception as e:
                print(f"снимок {p}: не JSON ({e})")
    if snap is None:
        print("СБОЙ: снимок не прочитан"); return 3

    rnd = random.Random(SEED)
    pick = ru_ev[:]
    rnd.shuffle(pick)
    pick = pick[:SAMPLE]
    ctl_target = None
    if CTL:
        # контроль: у РЕАЛЬНОЙ страницы подменяем HTML блока — ссылка на себя, мёртвая и чужая живая
        ctl_target = pick[0] if pick else None
        selfid_c = (re.search(r"/event/([0-9a-f-]{36})/", ctl_target or "") or [None, ""])[1]
        ids = [i for i in snap.keys() if not (ctl_target or "").startswith(SITE + "/event/" + i)]
        base_t = norm((snap.get(selfid_c[:8]) or {}).get("title_ru") or (snap.get(selfid_c[:8]) or {}).get("title") or "")
        ctl_html = ("<html><body><h2>Другие даты серии</h2><ul>"
                    f"<li><a href=\"/event/{selfid_c}/\">сама</a></li>"
                    "<li><a href=\"/event/00000000-0000-0000-0000-000000000000/\">мертвая</a></li></ul></body></html>")

    problems = {"SELF": 0, "DEAD": 0, "FOREIGN": 0, "NO_BLOCK": 0}
    checked_pages = 0
    links_total = 0
    for u in pick:
        if ctl_target and u == ctl_target:
            html, st = ctl_html, 200
        else:
            st, html = get(u, code=True)
            if st != 200 or not html:
                print(f"PAGE_STATUS {st} {u}")
                continue
            if re.search(r'class="event-past"', html):
                continue  # прошедшие не печатают интервалы — не мерим
        checked_pages += 1
        m = re.search(r"<h2[^>]*>\s*(?:Другие даты серии|Other dates[^<]*)", html, re.I)
        if not m:
            problems["NO_BLOCK"] += 1
            print(f"NO_BLOCK {u}")
            continue
        seg = html[m.end():]
        seg = seg[: seg.find("</ul>") + 5] if "</ul>" in seg else seg[:3000]
        hrefs = re.findall(r'href="(/(?:en/)?event/[0-9a-f-]{36}/)"', seg)
        selfid = (re.search(r"/event/([0-9a-f-]{36})/", u) or [None, ""])[1][:8]
        base = snap.get(selfid) or {}
        baset = norm(base.get("title_ru") or base.get("title") or "")
        if not hrefs:
            print(f"EMPTY_BLOCK {u}")
        for h in hrefs:
            links_total += 1
            hid = h.split("/event/")[1][:8]
            if hid == selfid:
                problems["SELF"] += 1; print(f"SELF {u}"); continue
            code, _ = get(SITE + h, code=True)
            if code != 200:
                problems["DEAD"] += 1; print(f"DEAD {code} {u} -> {h}"); continue
            other = snap.get(hid)
            if other and baset:
                ot = norm(other.get("title_ru") or other.get("title") or "")
                # пересечение значимых слов названий; для серии общее название должно совпадать заметно
                w1 = {w for w in baset.split() if len(w) >= 4}
                w2 = {w for w in ot.split() if len(w) >= 4}
                if w1 and w2 and len(w1 & w2) == 0:
                    problems["FOREIGN"] += 1
                    print(f"FOREIGN {u[:70]} -> {h} | {baset[:40]} <> {ot[:40]}")
    print(f"\nстраниц {checked_pages}, ссылок {links_total}")
    print("КЛАССЫ:", json.dumps(problems, ensure_ascii=False))
    bad = problems["SELF"] + problems["DEAD"] + problems["FOREIGN"]
    if checked_pages == 0:
        print("СБОЙ ЗАМЕРА: ни одной страницы не разобрано"); return 3
    if CTL:
        ok = problems["DEAD"] >= 1 and problems["SELF"] >= 1
        print("КОНТРОЛЬ:", "PASS" if ok else "СЛЕПОЙ (подставные не найдены)")
    print("ВЕРДИКТ:", "дефектов 0" if bad == 0 else f"дефектов {bad}")
    return 0 if bad == 0 else 4

sys.exit(main())
