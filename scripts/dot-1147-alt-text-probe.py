#!/usr/bin/env python3
"""dot-1147: alt-тексты картинок на детальных страницах событий (0 запросов к базе).

Класс, который до сих пор не мерился: у <img> на пререндеренных страницах события
должен быть осмысленный alt (не пустой, не имя файла, не «image/фото/logo»),
на EN-странице — без кириллицы. Проверяется по sitemap + HTML прода.

Секции:
  A контроль CASES (синтетический HTML обязан давать заданный вердикт)
  B инвентарь sitemap
  C выборка страниц (seed) — разбор <img>
  D дефекты с адресами

Запуск: python scripts/dot-1147-alt-text-probe.py [LIMIT]
"""
import random
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122.0 Safari/537.36")
SEED = 1147
LIMIT_DEFAULT = 60

PLACEHOLDER = re.compile(
    r"^(?:image|img|photo|picture|pic|logo|banner|icon|картинка|фото|изображение|логотип|баннер|иконка)$",
    re.I)
FILENAME = re.compile(r"\.(?:jpe?g|png|webp|avif|gif|svg)$", re.I)
CYR = re.compile(r"[А-Яа-яЁё]")
IMG_TAG = re.compile(r"<img\b[^>]*>", re.I | re.S)
ATTR = re.compile(r"""([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.S)


def attrs_of(tag):
    out = {}
    for m in ATTR.finditer(tag):
        out[m.group(1).lower()] = m.group(2) if m.group(2) is not None else m.group(3)
    return out


def classify(tag, lang):
    """Вернуть (дефект|None, причина) для одного <img>."""
    a = attrs_of(tag)
    src = a.get("src", "")
    if "alt" not in a:
        return "нет alt", src
    alt = (a.get("alt") or "").strip()
    # декоративные/трекеры: пустой alt законен, если картинка служебная
    if not alt:
        if re.search(r"(?:pixel|spacer|blank|1x1|track)", src, re.I):
            return None, src
        return "пустой alt", src
    if PLACEHOLDER.match(alt):
        return "alt-заглушка (%s)" % alt, src
    if FILENAME.search(alt) or "/" in alt:
        return "alt = имя файла", src
    if len(alt) < 3:
        return "alt короче 3 символов", src
    if lang == "en" and CYR.search(alt):
        return "кириллица в alt на EN-странице", src
    return None, src


def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                              "Accept-Language": "ru,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read().decode("utf-8", "replace")


def visible_note(html):
    return '<meta name="robots" content="' in html


def main():
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else LIMIT_DEFAULT
    print("== A. КОНТРОЛЬ СЕНСОРА ==")
    cases = [
        ('<img src="/a.webp" alt="Концерт на закате">', "ru", None),
        ('<img src="/a.webp">', "ru", "нет alt"),
        ('<img src="/a.webp" alt="">', "ru", "пустой alt"),
        ('<img src="/a.webp" alt="  ">', "ru", "пустой alt"),
        ('<img src="/a.webp" alt="image">', "ru", "alt-заглушка (image)"),
        ('<img src="/x/cover-800.webp" alt="cover-800.webp">', "ru", "alt = имя файла"),
        ('<img src="/a.webp" alt="ok">', "ru", "alt короче 3 символов"),
        ('<img src="/a.webp" alt="Yi">', "ru", "alt короче 3 символов"),
        ('<img src="/a.webp" alt="Концерт">', "en", "кириллица в alt на EN-странице"),
        ('<img src="/pixel.gif" alt="">', "ru", None),
        ('<img src="/logo.png" alt="События на карте">', "en", "кириллица в alt на EN-странице"),
        ('<img src="/a.webp" alt="Bali sunset concert">', "en", None),
        ('<img src="/a.webp" alt="Логотип">', "ru", "alt-заглушка (Логотип)"),
        ('<img src="/a.webp" alt="/uploads/x.jpg">', "ru", "alt = имя файла"),
    ]
    fails = 0
    for tag, lang, expect in cases:
        got, src = classify(tag, lang)
        ok = got == expect
        if not ok:
            fails += 1
            print("  FAIL:", tag, "->", got, "ожидали", expect)
    print("  CASES %d/%d" % (len(cases) - fails, len(cases)))
    if fails:
        print("СЕНСОР НЕ ГОДЕН, прогон остановлен")
        return 2

    print("== B. SITEMAP ==")
    try:
        st, xml = fetch(BASE + "/sitemap.xml", 40)
    except Exception as e:
        print("  sitemap error:", e)
        return 3
    urls = re.findall(r"<loc>([^<]+)</loc>", xml)
    ev_ru = [u for u in urls if "/event/" in u and "/en/" not in u]
    ev_en = [u for u in urls if "/en/event/" in u]
    print("  всего %d / event RU %d / EN %d" % (len(urls), len(ev_ru), len(ev_en)))

    rnd = random.Random(SEED)
    half = limit // 2
    sample = [(u, "ru") for u in rnd.sample(ev_ru, min(half, len(ev_ru)))]
    sample += [(u, "en") for u in rnd.sample(ev_en, min(half, len(ev_en)))]

    print("== C. СТРАНИЦЫ ==")
    defects, stats = [], {"pages": 0, "net": 0, "imgs": 0, "no_img_pages": 0,
                          "alt_bad": 0, "noindex": 0}

    def work(item):
        url, lang = item
        try:
            st, html = fetch(url)
        except Exception as e:
            return url, lang, None, "net:%s" % e
        return url, lang, html, st

    with ThreadPoolExecutor(max_workers=10) as ex:
        results = list(ex.map(work, sample))

    for url, lang, html, st in results:
        if html is None:
            stats["net"] += 1
            continue
        stats["pages"] += 1
        if st != 200:
            defects.append((url, "HTTP %s" % st))
            continue
        if visible_note(html):  # страница помечена noindex — это часть дизайна, но фиксируем
            stats["noindex"] += 1
        imgs = [t for t in IMG_TAG.findall(html)]
        stats["imgs"] += len(imgs)
        if not imgs:
            stats["no_img_pages"] += 1
        for tag in imgs:
            bad, src = classify(tag, lang)
            if bad:
                stats["alt_bad"] += 1
                defects.append((url, "%s [%s]" % (bad, src[:70])))

    for url, why in defects[:40]:
        print("  ДЕФЕКТ", url, "->", why)
    print("== D. ИТОГ ==")
    print("  страниц прочитано %d/%d, сетевых %d, noindex %d" %
          (stats["pages"], len(sample), stats["net"], stats["noindex"]))
    print("  картинок %d, страниц без картинок %d, дефектов alt %d" %
          (stats["imgs"], stats["no_img_pages"], len(defects)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
