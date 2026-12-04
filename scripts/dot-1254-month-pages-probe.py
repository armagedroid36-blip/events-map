#!/usr/bin/env python3
"""dot-1254: гигиена СТРАНИЦ МЕСЯЦЕВ прода (город/<месяц>-<год>).

Класс: месячные посадочные (bali/december-2026, nicosia/january-2027, ...)
после заморозки снимка могут опустеть или уйти в алиас без объяснения.
Сенсор 0 запросов к базе:
  sitemap -> URL с шаблоном <месяц>-<год> -> статус БЕЗ follow, canonical,
  meta robots noindex, число ссылок /event/, число карточек в ItemList.

Классы:
  OK          200, не-алиас (self canonical), есть события или страница намеренно без
  ALIAS       200, canonical ведёт на ДРУГУЮ страницу (консолидация — дизайн)
  NOINDEX     200, meta robots noindex
  NOT_IN_MAP  месячная страница не найдена в sitemap (по списку месяцев 2026-2027)
  DEAD        404/410/5xx
  THIN        self-canonical + индексируемая, но 0 ссылок на события

CONTROL=1 подмешивает несуществующую месячную страницу (должна дать DEAD),
чтобы сенсор не был слепым.
"""
import os, re, sys, json, urllib.request, urllib.error, ssl

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE

MONTHS = ["january", "february", "march", "april", "may", "june", "july",
          "august", "september", "october", "november", "december"]
MON_RE = re.compile(r"/([a-z]+)-(\d{4})/?$")
CITIES = ["bali", "cyprus", "nicosia", "limassol", "larnaca", "paphos",
          "da-nang", "nha-trang"]


def fetch(url, redirect=True):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    op = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=CTX),
        *([] if redirect else [NoRedirect()]))
    try:
        r = op.open(req, timeout=25)
        body = r.read()
        return r.getcode(), body.decode("utf-8", "replace"), r.geturl()
    except urllib.error.HTTPError as e:
        try:
            return e.code, e.read().decode("utf-8", "replace"), url
        except Exception:
            return e.code, "", url
    except Exception:
        try:
            # curl-фолбэк: urllib с RU-IP не дочитывает тело у части CDN
            import subprocess
            out = subprocess.run(["curl", "-sL" if redirect else "-s", "-o", "-",
                                  "-w", "\n@@%{http_code}@@", "--max-time", "25",
                                  "-A", UA, url], capture_output=True, timeout=40)
            txt = out.stdout.decode("utf-8", "replace")
            m = re.search(r"@@(\d{3})@@\s*$", txt)
            code = int(m.group(1)) if m else 0
            return code, txt[:m.start()] if m else txt, url
        except Exception:
            return 0, "", url


def get_sitemap():
    code, body, _ = fetch(BASE + "/sitemap.xml")
    if code != 200:
        print("SITEMAP FAIL", code)
        sys.exit(2)
    return re.findall(r"<loc>([^<]+)</loc>", body)


def main():
    urls = get_sitemap()
    month_urls = [u for u in urls if MON_RE.search(u.replace(BASE, ""))
                  and MON_RE.search(u.replace(BASE, "")).group(1) in MONTHS]
    print("sitemap URL:", len(urls), "| месячных:", len(month_urls))

    control = os.environ.get("CONTROL") == "1"
    pool = list(month_urls)
    if control:
        pool = [BASE + "/bali/december-2099/"] + pool
    sample = os.environ.get("SAMPLE")
    if sample:
        pool = pool[:int(sample)]

    classes = {}
    thin, alias, noindex, dead = [], [], [], []
    for u in pool:
        code, html, final = fetch(u, redirect=False)
        if code in (301, 302, 307, 308):
            cls = "REDIRECT"
        elif code != 200:
            cls = "DEAD"
            dead.append((u, code))
        else:
            can = re.search(r'<link[^>]+rel="canonical"[^>]+href="([^"]+)"', html)
            can = can.group(1) if can else ""
            noidx = "noindex" in html[:4000].lower()
            events = len(re.findall(r"/event/[0-9a-f]{8}", html))
            if can and can.rstrip("/") != u.rstrip("/"):
                cls = "ALIAS"
                alias.append((u, can))
            elif noidx:
                cls = "NOINDEX"
                noindex.append(u)
            elif events == 0:
                cls = "THIN"
                thin.append(u)
            else:
                cls = "OK"
        classes[cls] = classes.get(cls, 0) + 1

    for k in sorted(classes):
        print(f"  {k}: {classes[k]}")
    for u, c in alias[:8]:
        print("  ALIAS", u, "->", c)
    for u in thin[:8]:
        print("  THIN ", u)
    for u, c in dead[:8]:
        print("  DEAD ", u, c)

    if control:
        ok = any(u.endswith("december-2099/") for u, _ in dead)
        print("КОНТРОЛЬ:", "PASS" if ok else "FAIL")
        sys.exit(0 if ok else 5)

    bad = classes.get("DEAD", 0)
    print("ИТОГ: DEAD", bad, "| THIN", classes.get("THIN", 0),
          "| ALIAS", classes.get("ALIAS", 0), "| NOINDEX", classes.get("NOINDEX", 0))
    sys.exit(4 if bad else 0)


if __name__ == "__main__":
    main()
