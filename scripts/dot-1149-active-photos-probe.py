#!/usr/bin/env python
"""dot-1149: почему у карточек нет фото на витрине — фото-поле есть в базе, но
его НЕТ в фиде активных карточек (RPC list_active_event_cards).

Замер идёт только по файлам сайта (0 запросов к базе Supabase):
  A) public/data/events.json (снапшот активных, фолбэк-сборка) — есть ли поле photos;
  B) public/data/archive.json (архив, ПОЛНЫЕ колонки базы) — сколько карточек с photos;
  C) прод: страницы событий — у архивных карточек с фото обязан быть <img> в
     figure.event-photo, у активных (в снапшоте нет photos) — картинки нет.

Приёмка: если у архивных страниц img есть, а у активных нет — цепочка
база → пререндер → страница работает, и единственная причина «нет фото у 75%» —
отсутствие колонки photos в фиде активных карточек.
"""
import json
import random
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = r"C:\Users\armag\projects\events-map"
SITE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}


def load(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    return d if isinstance(d, list) else d.get("events") or d.get("cards") or []


def fetch(url):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        return "ERR:%s" % e


def page_photos(html):
    """(всего <img> в блоке figure.event-photo, первый alt)."""
    m = re.findall(r'<figure class="event-photo">.*?</figure>', html, re.S)
    if not m:
        return 0, ""
    imgs = re.findall(r"<img[^>]*>", m[0])
    alt = ""
    am = re.search(r'alt="([^"]*)"', m[0])
    if am:
        alt = am.group(1)
    return len(imgs), alt


def main():
    active = load(ROOT + r"\public\data\events.json")
    archive = load(ROOT + r"\public\data\archive.json")
    has_photos_key = "photos" in (active[0] if active else {})
    active_with = sum(1 for c in active if c.get("photos"))
    arch_with = [c for c in archive if c.get("photos")]
    print("A) активных карточек %d, поле photos в фиде: %s, с фото %d"
          % (len(active), "ЕСТЬ" if has_photos_key else "НЕТ", active_with))
    print("B) архивных %d, с фото %d (%.0f%%)" % (len(archive), len(arch_with), 100.0 * len(arch_with) / max(1, len(archive))))

    if active and "photos" not in active[0]:
        # в снапшоте фото нет вообще -> страницы активных карточек с фото быть не может
        active_with = 0

    rnd = random.Random(1149)
    arch_sample = rnd.sample(arch_with, min(20, len(arch_with)))
    act_sample = rnd.sample(active, min(20, len(active)))

    def url_for(c, base):
        slug = c.get("slug_ru") or c.get("slug_en") or c["id"]
        return "%s/event/%s/%s/" % (base, c["id"], slug)

    def check(c, base):
        html = fetch(url_for(c, base))
        if html.startswith("ERR:"):
            return ("net", 0, html[:60])
        n, alt = page_photos(html)
        return ("ok", n, alt)

    with ThreadPoolExecutor(max_workers=10) as ex:
        arch_res = list(ex.map(lambda c: check(c, SITE), arch_sample))
        act_res = list(ex.map(lambda c: check(c, SITE), act_sample))

    def report(name, rows, expect):
        okn = sum(1 for r in rows if r[0] == "ok")
        withimg = sum(1 for r in rows if r[0] == "ok" and r[1] >= 1)
        multi = sum(1 for r in rows if r[1] > 1)
        emptyalt = sum(1 for r in rows if r[0] == "ok" and r[1] >= 1 and not r[2].strip())
        nets = [r[2] for r in rows if r[0] == "net"]
        print("%s: прочитано %d/%d, с <img> %d, img>1 %d, пустой alt %d, сетевых %d %s"
              % (name, okn, len(rows), withimg, multi, emptyalt, len(nets), ("(%s)" % nets[0]) if nets else ""))
        return withimg, expect, okn

    aw, aexp, aok = report("C1 архивные (в базе фото есть)", arch_res, "есть img")
    tw, texp, tok = report("C2 активные (в фиде photos нет)", act_res, "img нет")

    # Архив: часть фото может отсечь resolveEventImages (мёртвый URL → логотип),
    # поэтому «img у всех архивных» не требование; требование — img там ЕСТЬ,
    # а у активных его нет вообще (в фиде поля photos нет).
    verdict = (aok == len(arch_sample) and tok == len(act_sample)
               and aw > 0 and tw == 0)
    print("ВЕРДИКТ: %s — %s"
          % ("ЦЕПОЧКА ПОДТВЕРЖДЕНА" if verdict else "ТРЕБУЕТ РАЗБОРА",
             "фото рендерится там, где поле есть, и отсутствует там, где его нет в фиде"
             if verdict else "ожидание не выполнено, см. числа выше"))
    return 0 if verdict else 1


if __name__ == "__main__":
    sys.exit(main())
