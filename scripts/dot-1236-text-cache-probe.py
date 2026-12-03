#!/usr/bin/env python3
"""Сенсор durable-кэша текстов событий (scripts/data/event-texts.json.gz).

0 запросов к базе: читает локальный кэш + публичные снимки витрины и отвечает
на один вопрос — сколько ЖИВЫХ ПРЕДСТОЯЩИХ карточек реально получат описание,
когда снимок соберётся в деградированном режиме (база под 402).

Зачем: механизм кэша (коммит 88fbad66) засевается ТОЛЬКО при живой базе.
Пока база закрыта по квоте, кэш пуст и with_description на проде = 0 — сенсор
показывает это числом, а не «вроде должно работать».

Переменные:
  FULL=url|path   снимок карточек (по умолчанию прод events-full.json)
  CACHE=path      файл кэша (по умолчанию scripts/data/event-texts.json.gz)
  CONTROL=1       подставляет одну карточку в кэш — сенсор обязан её увидеть

exit: 0 всё сходится, 2 кэш пуст (описаний на витрине нет), 3 сбой замера.
"""
import gzip
import json
import os
import sys
import urllib.request
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("CACHE") or os.path.join(ROOT, "scripts", "data", "event-texts.json.gz")
FULL = os.environ.get("FULL") or "https://mypins.site/data/events-full.json"


def load_json(src):
    if os.path.exists(src):
        return json.load(open(src, encoding="utf-8"))
    with urllib.request.urlopen(src, timeout=45) as r:
        return json.loads(r.read().decode("utf-8"))


def load_cache(path):
    if not os.path.exists(path):
        return {}, 0
    raw = gzip.open(path, "rb").read()
    return json.loads(raw.decode("utf-8")), len(raw)


def has_text(rec):
    if not isinstance(rec, dict):
        return False
    return any((rec.get(k) or "").strip() for k in ("d", "d_ru", "d_en"))


def main():
    cards = (load_json(FULL) or {}).get("cards") or []
    if not cards:
        print("СБОЙ ЗАМЕРА: снимок пуст или не разобран")
        return 3
    cache, raw_bytes = load_cache(CACHE)
    control = os.environ.get("CONTROL") == "1"
    today = date.today().isoformat()
    upcoming = [c for c in cards if (c.get("start_date") or "")[:10] >= today]
    if control and upcoming:
        cache = dict(cache)
        cache[str(upcoming[0].get("id"))] = {"d": "контрольный текст", "w": 1}
    have_on_page = sum(
        1
        for c in cards
        if any((c.get(k) or "").strip() for k in ("description", "description_ru", "description_en"))
    )
    would = [c for c in upcoming if has_text(cache.get(str(c.get("id"))))]
    print(f"кэш: {'есть' if raw_bytes else 'НЕТ ФАЙЛА'} · записей {len(cache)} · gzip {raw_bytes} б")
    print(f"снимок: карточек {len(cards)} · предстоящих {len(upcoming)} · с описанием на странице {have_on_page}")
    print(f"из кэша описание получат предстоящих: {len(would)}")
    if control:
        ok = any(str(c.get("id")) == str(upcoming[0].get("id")) for c in would)
        print(f"КОНТРОЛЬ: {'PASS' if ok else 'FAIL'} (подставленная карточка видна) ")
        return 0 if ok else 3
    if have_on_page == 0 and not cache:
        print("ВЕРДИКТ: кэш пуст — под 402 описаний на витрине нет; засеять можно только живой базой")
        return 2
    print("ВЕРДИКТ: OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
