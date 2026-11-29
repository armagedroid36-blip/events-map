#!/usr/bin/env python3
"""Зонд 1146: структура заголовков детальных страниц событий (h1..h4).

Класс: "страница события с битой или пустой иерархией заголовков".
Никогда не мерился: 1139-1145 проверяли содержимое, язык, JSON-LD, meta/og,
ссылки. Здесь — только заголовки.

0 запросов к базе: sitemap + HTML с mypins.site.
Встроенный контроль CASES (разбор заголовков) обязателен: без него "0 дефектов"
не результат.
"""
import re
import ssl
import sys
import random
import urllib.parse
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
SEED = 1146
SAMPLE_PER_LANG = 30


def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept-Language": "ru,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        return r.status, r.read().decode("utf-8", "replace")


TAG_RE = re.compile(r"<(h[1-4])\b([^>]*)>(.*?)</\1>", re.I | re.S)
SCRIPT_RE = re.compile(r"<script\b.*?</script>|<style\b.*?</style>", re.I | re.S)


def headings(html):
    """Список (level, text) в порядке появления, вне script/style."""
    clean = SCRIPT_RE.sub(" ", html)
    out = []
    for m in TAG_RE.finditer(clean):
        lvl = int(m.group(1)[1])
        text = re.sub(r"<[^>]+>", " ", m.group(3))
        text = re.sub(r"&[a-z#0-9]+;", " ", text)
        text = re.sub(r"\s+", " ", text).strip()
        out.append((lvl, text))
    return out


def analyze(hs):
    """Возвращает список дефектов иерархии."""
    issues = []
    h1 = [t for l, t in hs if l == 1]
    if len(h1) == 0:
        issues.append("нет h1")
    elif len(h1) > 1:
        issues.append(f"h1 {len(h1)} шт")
    if h1 and not h1[0].strip():
        issues.append("h1 пустой")
    # пропуск уровней: h3 без предшествующего h1/h2
    seen = set()
    for l, t in hs:
        if l >= 3 and (l - 1) not in seen and l - 1 != 1:
            issues.append(f"пропуск уровня h{l-1} перед h{l}")
            break
        if l == 3 and 2 not in seen and 1 not in seen:
            issues.append("h3 без h1/h2")
            break
        seen.add(l)
    empties = [l for l, t in hs if not t]
    if empties:
        issues.append(f"пустых заголовков {len(empties)}")
    # дубли текста подряд
    texts = [t.lower() for _, t in hs if t]
    if len(texts) != len(set(texts)):
        issues.append("повтор текста заголовка")
    return issues, len(h1)


def case_control():
    cases = []
    cases.append(("ok", "<h1>A</h1><h2>B</h2><h3>C</h3>", 0))
    cases.append(("нет h1", "<h2>B</h2>", 1))
    cases.append(("два h1", "<h1>A</h1><h1>B</h1>", 1))
    cases.append(("пустой h1", "<h1> </h1><h2>B</h2>", 1))
    cases.append(("пропуск h3", "<h1>A</h1><h3>C</h3>", 1))
    cases.append(("h3 без h2", "<h1>A</h1><p>x</p><h3>C</h3>", 1))
    cases.append(("пустой h2", "<h1>A</h1><h2></h2>", 1))
    cases.append(("дубль текста", "<h1>A</h1><h2>Same</h2><h2>Same</h2>", 1))
    cases.append(("script вырезан", "<script>var a='<h2>x</h1>'</script><h1>A</h1>", 0))
    cases.append(("теги внутри", "<h1>Title <b>bold</b></h1><h2>B</h2>", 0))
    ok = 0
    for name, html, expect in cases:
        hs = headings(html)
        issues, _ = analyze(hs)
        got = 1 if issues else 0
        if got == expect:
            ok += 1
        else:
            print(f"  КОНТРОЛЬ FAIL: {name}: ожидали {expect}, получили {got} {issues}")
    print(f"КОНТРОЛЬ CASES: {ok}/{len(cases)}")
    return ok == len(cases)


def main():
    print("=== A. контроль сенсора ===")
    if not case_control():
        print("КОНТРОЛЬ НЕ ПРОЙДЕН — результаты не засчитываются")
        return 2

    print("=== B. sitemap ===")
    st, sm = get(f"{BASE}/sitemap.xml")
    locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)
    ru = [u for u in locs if "/event/" in u and "/en/event/" not in u]
    en = [u for u in locs if "/en/event/" in u]
    print(f"sitemap {len(locs)} URL; event RU {len(ru)} / EN {len(en)}")
    if not ru or not en:
        print("sitemap без event-URL — замер невозможен")
        return 2

    rnd = random.Random(SEED)
    sample = rnd.sample(ru, min(SAMPLE_PER_LANG, len(ru))) + \
        rnd.sample(en, min(SAMPLE_PER_LANG, len(en)))

    print(f"=== C. выборка {len(sample)} страниц (seed {SEED}) ===")
    results = []

    def work(u):
        try:
            st, html = get(u)
            return u, st, html, None
        except urllib.error.HTTPError as e:
            return u, e.code, None, f"HTTP {e.code}"
        except Exception as e:
            return u, 0, None, type(e).__name__

    with ThreadPoolExecutor(max_workers=8) as ex:
        for u, st, html, err in ex.map(work, sample):
            results.append((u, st, html, err))

    net = sum(1 for r in results if r[3])
    ok200 = sum(1 for r in results if r[1] == 200)
    defects = []
    stats = []
    for u, st, html, err in results:
        if err or st != 200:
            continue
        hs = headings(html)
        issues, nh1 = analyze(hs)
        stats.append((len(hs), nh1, len([1 for l, _ in hs if l == 2])))
        if issues:
            defects.append((u, issues))

    print(f"прочитано {len(results)}, 200: {ok200}, ошибок сети/статуса: {net}")
    if stats:
        tot = [s[0] for s in stats]
        h2 = [s[2] for s in stats]
        print(f"заголовков/страницу min {min(tot)} / медиана {sorted(tot)[len(tot)//2]} / max {max(tot)}")
        print(f"h2/страницу min {min(h2)} / медиана {sorted(h2)[len(h2)//2]} / max {max(h2)}")
    print(f"ДЕФЕКТОВ ИЕРАРХИИ: {len(defects)}")
    for u, iss in defects[:15]:
        print(f"  {u.split('/event/')[-1][:60]} :: {'; '.join(iss)}")
    return 0 if not defects else 1


if __name__ == "__main__":
    sys.exit(main())
