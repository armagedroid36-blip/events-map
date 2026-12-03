#!/usr/bin/env python3
"""dot-1249: внутренние ссылки страницы СОБЫТИЯ -> город (0 запросов к базе).

Класс: карточка события ведёт на свою городскую посадочную (хлебные крошки),
ссылка живая (200), город в ссылке совпадает с <address> страницы.

Классы: NO_ADDRESS / NO_CITY_LINK / CITY_MISMATCH / CITY_DEAD / SIMILAR_0 / NET.
CONTROL=1 — подставляет заведомо битую ссылку на первой странице (сенсор не слепой).
SAMPLE=N (по умолчанию 40), SEED=N.
"""
import os
import random
import re
import sys
import urllib.error
import urllib.request

SITEMAP = "https://mypins.site/sitemap.xml"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
SAMPLE = int(os.environ.get("SAMPLE", "40"))
SEED = int(os.environ.get("SEED", "1249"))


def get(url, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read().decode("utf-8", "ignore")


def main():
    st, sm = get(SITEMAP, 30)
    urls = re.findall(r"<loc>([^<]+)</loc>", sm)
    ev = [u.strip() for u in urls if "/event/" in u and "/en/" not in u]
    rnd = random.Random(SEED)
    pick = rnd.sample(ev, min(SAMPLE, len(ev)))
    if os.environ.get("CONTROL") == "1":
        pick[0] = pick[0] + "broken-control-xyz/"
        print("КОНТРОЛЬ: первая страница испорчена намеренно")

    problems = {}
    ok = 0
    for u in pick:
        try:
            st, h = get(u)
        except Exception as e:
            problems.setdefault("NET", []).append((u, repr(e)[:60]))
            continue
        if st != 200:
            problems.setdefault("NET", []).append((u, f"status {st}"))
            continue
        # <address> бывает с атрибутами/переносами — берём текст внутри тегов.
        addr = re.search(r"<address[^>]*>(.*?)</address>", h, re.S)
        if not addr:
            problems.setdefault("NO_ADDRESS", []).append((u, "нет <address>"))
            continue
        city = re.sub(r"<[^>]+>", "", addr.group(1)).strip()
        # Питфол: у Кипра крошка «Главная › Кипр › Ларнака › событие» — брать
        # САМУЮ ГЛУБОКУЮ ссылку (последнюю), а не первую, иначе страна
        # рапортуется как несовпадение города (ложный дефект).
        block = re.search(r"Хлебные крошки(.{0,900}?)</p>", h, re.S)
        links = re.findall(r'<a href="/([a-z0-9-]+)/">([^<]+)</a>', block.group(1)) if block else []
        if not links:
            problems.setdefault("NO_CITY_LINK", []).append((u, city))
            continue
        slug, label = links[-1][0], links[-1][1].strip()
        # Дизайн: районы Бали (Убуд/Чангу/Семиньяк/Табанан) ведут на хаб «Бали»
        # — это штатная консолидация cityPath, не расхождение.
        bali_ok = slug == 'bali' and ('бали' in city.lower() or 'bali' in city.lower())
        if not bali_ok and label.lower() not in city.lower() and 'кипр' not in label.lower():
            problems.setdefault("CITY_MISMATCH", []).append((u, f"{city} vs {label}"))
        try:
            cst, _ = get(f"https://mypins.site/{slug}/", 20)
            if cst != 200:
                problems.setdefault("CITY_DEAD", []).append((u, f"{slug} {cst}"))
        except Exception as e:
            problems.setdefault("CITY_DEAD", []).append((u, f"{slug} {repr(e)[:40]}"))
        if not re.search(r"Похожие события", h):
            problems.setdefault("SIMILAR_0", []).append((u, city))
        ok += 1

    print(f"событий в sitemap: {len(ev)}, проверено страниц: {len(pick)}, разобрано: {ok}")
    for k, v in problems.items():
        print(f"{k}: {len(v)}")
        for u, d in v[:4]:
            print(f"   {u.split('/event/')[1][:40]} :: {d}")
    total = sum(len(v) for v in problems.values())
    print(f"ПРОБЛЕМНЫХ: {total}")
    if ok == 0:
        print("СБОЙ ЗАМЕРА: ни одна страница не разобрана")
        return 3
    return 4 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
