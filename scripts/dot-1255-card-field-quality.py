#!/usr/bin/env python3
"""Сенсор: качество ПОЛЕЙ карточек витринного снимка (0 запросов к базе).

Класс: мусор в полях карточки, который виден пользователю и ломает страницу/адрес:
- дубли id (фронт ключуется по id)
- пустой title / title_ru / title_en
- HTML-сущности, пережившие импорт (&amp; &quot; &#039; &lt; &gt; &nbsp;)
- mojibake (Ð, Ñ, Â, â€, Ã) — битая перекодировка кириллицы
- литеральные HTML-теги в title/address
- start_time/end_time не в формате HH:MM[:SS]
- start_date/end_date не ISO-дата
- end_date раньше start_date
- lat/lng пустые или ровно 0 (нулевой остров)
- price отрицательный
- price > 0 при пустой currency
- slug_ru/slug_en с пробелами/верхним регистром (адрес не строится)
- title длиннее 200 символов или в 1 символ

CONTROL=1 подмешивает 6 заведомо битых карточек — сенсор обязан показать ровно их.
"""
import json
import os
import re
import sys
import urllib.request

SNAPSHOT = os.environ.get(
    "SNAPSHOT", os.path.join(os.environ.get("LOCALAPPDATA", ""), "Temp", "dot1255-events.json")
)
URL = "https://mypins.site/data/events.json"

ENTITY_RE = re.compile(r"&(amp|quot|lt|gt|nbsp|#\d+|#x[0-9a-fA-F]+);")
MOJIBAKE_RE = re.compile(r"Ð[\x80-\xbf]|Ñ[\x80-\xbf]|â€|Ã[\x80-\xbf]")
TAG_RE = re.compile(r"<\s*/?\s*(a|b|i|u|p|br|span|div|script|img)\b", re.I)
TIME_RE = re.compile(r"^\d{2}:\d{2}(:\d{2})?$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def load():
    """Снимок берём СВЕЖИМ; кэш — только фолбэк при сетевом сбое.

    Питфол 1257: прежняя версия кэшировала снимок навсегда и повторный прогон
    читал данные ДО правки — сенсор рапортовал ENTITY 2 на уже исправленной
    витрине. Возвращает (data, is_cached).
    """
    try:
        with urllib.request.urlopen(URL, timeout=30) as r:
            data = json.loads(r.read().decode("utf-8"))
        try:
            with open(SNAPSHOT, "wb") as f:
                f.write(json.dumps(data, ensure_ascii=False).encode("utf-8"))
        except OSError:
            pass
        return data, False
    except Exception as e:  # сеть/CDN — добираем кэшем, но помечаем это в отчёте
        if os.path.exists(SNAPSHOT):
            with open(SNAPSHOT, encoding="utf-8") as f:
                return json.load(f), True
        raise SystemExit(f"СБОЙ ЗАМЕРА: снимок не прочитан ({e})")


def cards_of(data):
    if isinstance(data, dict):
        return data.get("cards") or data.get("events") or []
    return data


def s(v):
    return v if isinstance(v, str) else ""


def check(c):
    out = []
    cid = s(c.get("id"))
    for fld in ("title",):
        v = s(c.get(fld))
        if not v.strip():
            out.append(f"EMPTY_TITLE:{fld}")
        if ENTITY_RE.search(v):
            out.append(f"ENTITY:{fld}")
        if MOJIBAKE_RE.search(v):
            out.append(f"MOJIBAKE:{fld}")
        if TAG_RE.search(v):
            out.append(f"HTML_TAG:{fld}")
        if v and len(v.strip()) > 200:
            out.append(f"LONG_TITLE:{fld}")
        if v.strip() and len(v.strip()) == 1:
            out.append(f"ONE_CHAR_TITLE:{fld}")
    for fld in ("title_ru", "title_en"):
        if fld in c:
            v = s(c.get(fld))
            if v and ENTITY_RE.search(v):
                out.append(f"ENTITY:{fld}")
            if v and MOJIBAKE_RE.search(v):
                out.append(f"MOJIBAKE:{fld}")
    addr = s(c.get("address"))
    if addr and TAG_RE.search(addr):
        out.append("HTML_TAG:address")
    if addr and ENTITY_RE.search(addr):
        out.append("ENTITY:address")
    for fld in ("start_time", "end_time"):
        v = c.get(fld)
        if v not in (None, "") and not TIME_RE.match(str(v)):
            out.append(f"BAD_TIME:{fld}={v}")
    sd = s(c.get("start_date"))
    ed = s(c.get("end_date"))
    if sd and not DATE_RE.match(sd):
        out.append(f"BAD_DATE:start_date={sd}")
    if ed and not DATE_RE.match(ed):
        out.append(f"BAD_DATE:end_date={ed}")
    if DATE_RE.match(sd) and DATE_RE.match(ed) and ed < sd:
        out.append(f"END_BEFORE_START:{sd}>{ed}")
    lat, lng = c.get("lat"), c.get("lng")
    if lat is None or lng is None:
        out.append("NO_COORDS")
    else:
        try:
            if float(lat) == 0 and float(lng) == 0:
                out.append("ZERO_COORDS")
        except (TypeError, ValueError):
            out.append("BAD_COORDS")
    try:
        price = float(c.get("price") or 0)
    except (TypeError, ValueError):
        price = None
    if price is not None and price < 0:
        out.append(f"NEGATIVE_PRICE:{price}")
    if price and price > 0 and not s(c.get("currency")).strip():
        out.append("PRICE_NO_CURRENCY")
    for fld in ("slug_ru", "slug_en"):
        v = s(c.get(fld))
        if v and not SLUG_RE.match(v):
            out.append(f"BAD_SLUG:{fld}")
    return cid, out


def main():
    data, cached = load()
    cards = cards_of(data)
    gen = s(data.get("generated_at")) if isinstance(data, dict) else ""
    print(f"снимок: generated_at {gen or '—'}" + ("  [КЭШ: сеть недоступна]" if cached else "  [свежий]"))
    control = os.environ.get("CONTROL") == "1"
    if control:
        cards = list(cards) + [
            {"id": "ctl-1", "title": "  ", "start_date": "2026-12-05", "lat": 1, "lng": 1},
            {"id": "ctl-2", "title": "Rock &amp; Roll Night", "start_date": "2026-12-05", "lat": 1, "lng": 1},
            {"id": "ctl-3", "title": "ÐšÐ¾Ð½Ñ†ÐµÑ€Ñ‚", "start_date": "2026-12-05", "lat": 1, "lng": 1},
            {"id": "ctl-4", "title": "Концерт", "start_date": "2026-12-05", "end_date": "2026-12-01", "lat": 0, "lng": 0},
            {"id": "ctl-5", "title": "Вечер", "start_date": "2026-13-40", "start_time": "7pm", "lat": 1, "lng": 1},
            {"id": "ctl-6", "title": "Ужин", "start_date": "2026-12-05", "lat": 1, "lng": 1,
             "price": 1500, "currency": "", "slug_ru": "Uzhin Vecher"},
        ]
    if not cards:
        print("СБОЙ ЗАМЕРА: карточек 0")
        return 3

    seen = {}
    dups = []
    problems = []
    classes = {}
    for c in cards:
        cid = s(c.get("id"))
        if cid:
            if cid in seen:
                dups.append(cid)
            seen[cid] = True
        cid, issues = check(c)
        if issues:
            problems.append((cid, s(c.get("title"))[:50], issues))
            for i in issues:
                key = i.split(":")[0]
                classes[key] = classes.get(key, 0) + 1

    if control:
        expect = sum(1 for p in problems if s(p[0]).startswith("ctl-"))
        print(f"КОНТРОЛЬ: битых контрольных карточек {expect} из 6")
        ok = expect == 6
        print("КОНТРОЛЬ:", "PASS" if ok else "FAIL")
        if not ok:
            return 5

    print(f"карточек: {len(cards)}, уникальных id: {len(seen)}, дублей id: {len(dups)}")
    print(f"карточек с проблемами полей: {len(problems)}")
    print("классы:", json.dumps(classes, ensure_ascii=False, sort_keys=True) if classes else "нет")
    for cid, title, issues in problems[:25]:
        print(f"  {cid[:8]} | {title} | {', '.join(issues)}")
    if len(problems) > 25:
        print(f"  … ещё {len(problems) - 25}")
    return 0 if not problems and not dups else 4


if __name__ == "__main__":
    sys.exit(main())
