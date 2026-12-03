#!/usr/bin/env python3
"""dot-1250: обратное направление ссылочного графа — ПОСАДОЧНАЯ (город, город/категория) -> события (0 запросов к базе).

Класс: посадочная страница обязана вести на свои события, ссылки должны быть живыми,
страницы событий — быть в sitemap, а событие — принадлежать городу посадочной
(хлебные крошки страницы события, та же логика, что в dot-1249, но в обратную сторону).

Классы: NO_EVENTS / OFF_SITEMAP / DEAD / CITY_MISMATCH / NET.
NO_EVENTS на самоканонической странице — кандидат в дефект (тонкая страница),
на алиасе (canonical ведёт в другое место) — норма консолидации.
CONTROL=1 — подставляет заведомо битый event-URL на первую страницу (сенсор не слепой).
SAMPLE=N (по умолчанию 15), SEED=N.
"""
import os
import random
import re
import urllib.error
import urllib.request

SITEMAP = "https://mypins.site/sitemap.xml"
BASE = "https://mypins.site"
STATIC_PAGES = {"about", "blog", "for-organizers", "en", "org", "privacy", "contacts", "terms"}
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
SAMPLE = int(os.environ.get("SAMPLE", "15"))
SEED = int(os.environ.get("SEED", "1250"))
LINKS_PER_PAGE = int(os.environ.get("LINKS", "2"))
HUBS = {"bali", "cyprus"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def get(url, timeout=25, nofollow=False):
    req = urllib.request.Request(url, headers=UA)
    if nofollow:
        with OPENER.open(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "ignore")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read().decode("utf-8", "ignore")


def breadcrumb_slug(h):
    block = re.search(r"Хлебные крошки(.{0,900}?)</p>", h, re.S)
    if not block:
        return None
    links = re.findall(r'<a href="/([a-z0-9-]+)/">([^<]+)</a>', block.group(1))
    return links[-1][0] if links else None


def main():
    st, sm = get(SITEMAP, 30)
    urls = [u.strip() for u in re.findall(r"<loc>([^<]+)</loc>", sm)]
    ru_events = {m for u in urls if "/event/" in u and "/en/" not in u
                 for m in re.findall(r"/event/([0-9a-f-]{36})/", u)}
    landings = []
    for u in urls:
        path = u.replace(BASE, "").strip("/")
        if not path or path.startswith(("en/", "event/", "blog/", "org/", "assets/")):
            continue
        if path in STATIC_PAGES:
            continue
        segs = path.split("/")
        if len(segs) > 2 or path in ("manifest.webmanifest", "favicon.ico", "favicon.png"):
            continue
        landings.append(u)
    landings.sort()
    rnd = random.Random(SEED)
    if os.environ.get("CENSUS") == "1":
        pick = landings[:]
        print(f"ПЕРЕПИСЬ: все посадочные ({len(pick)}), поштучные проверки ссылок отключены")
    else:
        pick = rnd.sample(landings, min(SAMPLE, len(landings)))
    if os.environ.get("CONTROL") == "1":
        pick.insert(0, BASE + "/nha-trang/control-broken-landing-xyz/")
        print("КОНТРОЛЬ: первая посадочная испорчена намеренно")
    if os.environ.get("VERBOSE") == "1":
        print("ВЫБОРКА:", ", ".join(x.replace(BASE, "") for x in pick))

    problems = {}
    stats = {"pages": 0, "event_links": 0, "checked": 0}
    for u in pick:
        slug = u.replace(BASE, "").strip("/").split("/")[0]
        try:
            st, h = get(u)
        except Exception as e:
            problems.setdefault("NET", []).append((u, repr(e)[:60]))
            continue
        if st != 200:
            problems.setdefault("NET", []).append((u, f"status {st}"))
            continue
        stats["pages"] += 1
        canon = re.search(r'<link rel="canonical" href="([^"]+)"', h)
        canon = canon.group(1) if canon else ""
        self_canon = canon.rstrip("/") == u.rstrip("/")
        ev_links = sorted({m for m in re.findall(r'/event/([0-9a-f-]{36})/', h)})
        stats["event_links"] += len(ev_links)
        if not ev_links:
            key = "NO_EVENTS" if self_canon else "NO_EVENTS_ALIAS"
            problems.setdefault(key, []).append((u, canon[20:60]))
            continue
        off = [e for e in ev_links if e not in ru_events]
        if off:
            problems.setdefault("OFF_SITEMAP", []).append((u, f"{len(off)} из {len(ev_links)}"))
        # проверяем первые N ссылок: живая и того же города
        for eid in ([] if os.environ.get("CENSUS") == "1" else ev_links[:LINKS_PER_PAGE]):
            url = next((x for x in urls if eid in x and "/event/" in x and "/en/" not in x), None)
            if not url:
                continue
            stats["checked"] += 1
            try:
                est, eh = get(url, 20, nofollow=True)
            except Exception as e:
                problems.setdefault("DEAD", []).append((url, repr(e)[:50]))
                continue
            if est != 200:
                problems.setdefault("DEAD", []).append((url, f"status {est}"))
                continue
            if slug not in HUBS:
                crumb = breadcrumb_slug(eh)
                if crumb is None:
                    problems.setdefault("CITY_UNKNOWN", []).append((url, "нет крошки"))
                elif crumb != slug:
                    problems.setdefault("CITY_MISMATCH", []).append((url, f"{slug} vs {crumb}"))

    print(f"ЗАМЕР: посадочных в sitemap {len(landings)}, выборка {len(pick)}, разобрано {stats['pages']}")
    print(f"ссылок на события на страницах {stats['event_links']}, проверено поштучно {stats['checked']}")
    total = 0
    for k in ("NO_EVENTS", "NO_EVENTS_ALIAS", "OFF_SITEMAP", "DEAD", "CITY_MISMATCH", "CITY_UNKNOWN", "NET"):
        v = problems.get(k, [])
        if k != "NO_EVENTS_ALIAS":
            total += len(v)
        print(f"{k}: {len(v)}")
        for item in v[:5]:
            print("   ", item)
    defects = total
    print(f"ДЕФЕКТОВ: {defects}")
    raise SystemExit(4 if defects else 0)


if __name__ == "__main__":
    main()
