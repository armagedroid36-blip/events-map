#!/usr/bin/env python3
"""dot-1246: базовая доступность/SEO-гигиена статических страниц прода (0 запросов к базе).

Проверяет на выборке RU-страниц событий и посадочных:
  NO_LANG / EMPTY_LANG  — <html lang> отсутствует или пуст
  NO_H1 / MULTI_H1 / EMPTY_H1 — заголовок первого уровня
  IMG_NO_ALT:n          — <img> без атрибута alt
  A_EMPTY:n             — <a> без текста и без aria-label (нет доступного имени)
  STATUS:xxx / ERR:xxx  — страница не 200

Запуск: python scripts/dot-1246-a11y-probe.py [SAMPLE=25]
Контроль (разбор синтетического HTML, без сети): SELF=1
  SELF=1 печатает 4 кейса: чистый / без alt / без h1 / без lang+a-пустая.
"""
import concurrent.futures
import os
import random
import re
import sys
import urllib.request

BASE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/120 Safari/537.36"}
SEED = 1246


def get(u):
    req = urllib.request.Request(u, headers=UA)
    with urllib.request.urlopen(req, timeout=25) as f:
        return f.status, f.read().decode("utf-8", "replace")


def analyse(html):
    """Чистая функция разбора: HTML -> список классов проблем."""
    p = []
    m = re.search(r'<html[^>]*\slang="([^"]*)"', html)
    if not m:
        p.append("NO_LANG")
    elif not m.group(1).strip():
        p.append("EMPTY_LANG")
    h1 = re.findall(r"<h1[^>]*>(.*?)</h1>", html, re.S)
    if not h1:
        p.append("NO_H1")
    elif len(h1) > 1:
        p.append("MULTI_H1")
    elif not re.sub(r"<[^>]+>", "", h1[0]).strip():
        p.append("EMPTY_H1")
    imgs = re.findall(r"<img\b[^>]*>", html, re.I)
    noalt = [t for t in imgs if not re.search(r"\balt\s*=", t, re.I)]
    if noalt:
        p.append("IMG_NO_ALT:%d" % len(noalt))
    bad = 0
    for tag in re.findall(r"<a\b([^>]*)>(.*?)</a>", html, re.S):
        attrs, inner = tag
        if re.search(r"aria-label\s*=\s*[\"'][^\"']+\"", attrs):
            continue
        if not re.sub(r"<[^>]+>", "", inner).strip():
            bad += 1
    if bad:
        p.append("A_EMPTY:%d" % bad)
    return p


def self_test():
    cases = [
        ("чистый", '<html lang="ru"><h1>Событие</h1><img alt="фото" src="a.jpg"><a href="/x">ссылка</a></html>', []),
        ("без alt", '<html lang="ru"><h1>Событие</h1><img src="a.jpg"></html>', ["IMG_NO_ALT:1"]),
        ("без h1", '<html lang="ru"><h2>Событие</h2><img alt="f" src="a.jpg"></html>', ["NO_H1"]),
        ("без lang + пустая ссылка", '<html><h1>Событие</h1><a href="/x"><span></span></a></html>', ["NO_LANG", "A_EMPTY:1"]),
    ]
    bad = 0
    for name, html, want in cases:
        got = analyse(html)
        ok = got == want
        bad += 0 if ok else 1
        print(f"SELF {'PASS' if ok else 'FAIL'} {name}: got={got} want={want}")
    print(f"SELF итог: {len(cases) - bad}/{len(cases)}")
    sys.exit(0 if bad == 0 else 5)


def work(u):
    try:
        st, html = get(u)
        return u, st, analyse(html) if st == 200 else ["STATUS:%d" % st]
    except Exception as e:  # сеть/404 — тоже класс
        return u, 0, ["ERR:%s" % type(e).__name__]


def main():
    if os.environ.get("SELF") == "1":
        self_test()
    st, sm = get(BASE + "/sitemap.xml")
    urls = re.findall(r"<loc>(.*?)</loc>", sm)
    ev = [u for u in urls if "/event/" in u and "/en/" not in u]
    land = [u for u in urls if u.count("/") == 4 and "/event/" not in u
            and "/en/" not in u and not u.rstrip("/").endswith(("/blog", "/org"))]
    n = int(os.environ.get("SAMPLE", "25"))
    random.seed(SEED)
    sample = random.sample(ev, min(n, len(ev))) + random.sample(land, min(10, len(land)))
    print(f"sitemap {len(urls)} url, event {len(ev)}, landing {len(land)}, sample {len(sample)}")
    problems = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for u, st, pr in ex.map(work, sample):
            if pr:
                problems += 1
                print(f"  {st} {u.replace(BASE, '')} -> {','.join(pr)}")
    print(f"ПРОБЛЕМНЫХ: {problems} из {len(sample)}")
    sys.exit(4 if problems else 0)


main()
