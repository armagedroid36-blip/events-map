#!/usr/bin/env python3
"""Сенсор dot-1221: могут ли ЛОКАЛЬНЫЕ файлы добрать фото/описание живым карточкам.

Контекст: база под 402, снапшот витрины деградирован (with_photos=10,
with_description=0). Проверяем офлайн, сколько ЖИВЫХ карточек можно обогатить
из уже собранных локальных файлов — по точному id, без выдумок:

  public/data/archive.json        — архив прошедших событий (полные строки)
  scripts/data/photo-plan.json    — локальный план фото (id → photo)

Правило: сопоставление ТОЛЬКО по id. Если id живой карточки нет в доноре,
считать «восстановимо по названию/дате» нельзя — так уже намерили 1220
(43 карточки по soft-ключу, 28 предстоящих) и признали неоправданным.

Запуск: python scripts/dot-1221-local-donor-probe.py [--ctl]
0 запросов к базе и сети. Выход: 3, если снимок пуст (сбой замера, не «чисто»).
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVENTS = os.path.join(ROOT, "public", "data", "events.json")
ARCHIVE = os.path.join(ROOT, "public", "data", "archive.json")
PLAN = os.path.join(ROOT, "scripts", "data", "photo-plan.json")
TODAY = "2026-12-02"


def cards_of(payload):
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return []
    return payload.get("cards") or payload.get("events") or []


def photo(card):
    for k in ("photos", "photo", "photo_url", "image_url"):
        v = card.get(k)
        if isinstance(v, list):
            v = v[0] if v else None
        if isinstance(v, str) and v.strip():
            return v.strip()
    return None


def desc(card):
    for k in ("description_ru", "description", "description_en"):
        v = card.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return None


def read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main():
    ctl = "--ctl" in sys.argv
    if not (os.path.exists(EVENTS) and os.path.exists(ARCHIVE)):
        print("СБОЙ ЗАМЕРА: нет public/data/events.json или archive.json")
        return 3
    active = cards_of(read(EVENTS))
    archive = cards_of(read(ARCHIVE))
    plan = cards_of(read(PLAN)) if os.path.exists(PLAN) else []
    if len(active) < 50:
        print(f"СБОЙ ЗАМЕРА: живых карточек {len(active)} — снимок пуст/битый")
        return 3

    archive_by_id = {str(r["id"]): r for r in archive if r.get("id")}
    plan_by_id = {str(p["id"]): p for p in plan if p.get("id")}

    if ctl:
        # Контроль: подставляем живую карточку с заведомо известным донором.
        # Сенсор обязан увидеть ровно +1 восстановимую по каждому полю.
        donor = {"id": "ctl-1221", "photos": ["https://example.invalid/a.jpg"], "description": "контроль"}
        archive_by_id["ctl-1221"] = donor
        plan_by_id["ctl-1221"] = {"id": "ctl-1221", "photo": "https://example.invalid/a.jpg"}
        active = active + [{"id": "ctl-1221", "start_date": TODAY, "title": "CONTROL"}]

    upcoming = [c for c in active if str(c.get("start_date") or "") >= TODAY]
    stats = {
        "active": len(active),
        "upcoming": len(upcoming),
        "archive_id_hit": 0,
        "recover_photo": 0,
        "recover_desc": 0,
        "up_photo": 0,
        "up_desc": 0,
        "plan_hit": 0,
        "plan_photo": 0,
    }
    for c in active:
        cid = str(c.get("id") or "")
        is_up = str(c.get("start_date") or "") >= TODAY
        row = archive_by_id.get(cid)
        if row:
            stats["archive_id_hit"] += 1
            if not photo(c) and photo(row):
                stats["recover_photo"] += 1
                stats["up_photo"] += is_up
            if not desc(c) and desc(row):
                stats["recover_desc"] += 1
                stats["up_desc"] += is_up
        p = plan_by_id.get(cid)
        if p and not photo(c):
            stats["plan_hit"] += 1
            if p.get("photo"):
                stats["plan_photo"] += 1

    print(f"живых карточек: {stats['active']}, предстоящих: {stats['upcoming']}")
    print(f"archive.json: строк {len(archive)}; id живых найден в архиве: {stats['archive_id_hit']}")
    print(f"  восстановимо фото по id: {stats['recover_photo']} (из них предстоящих {stats['up_photo']})")
    print(f"  восстановимо описание по id: {stats['recover_desc']} (из них предстоящих {stats['up_desc']})")
    print(f"photo-plan.json: записей {len(plan)}; живых карточек в плане: {stats['plan_hit']} (фото даёт {stats['plan_photo']})")
    verdict = "доноры локальных файлов НЕ закрывают дефицит" if stats["up_photo"] < 50 and stats["up_desc"] < 50 else "доноры дают заметное покрытие — рассмотреть слияние"
    print(f"ВЕРДИКТ: {verdict}")
    if ctl:
        ok = stats["recover_photo"] >= 1 and stats["recover_desc"] >= 1 and stats["plan_photo"] >= 1
        print("КОНТРОЛЬ:", "PASS" if ok else "FAIL — сенсор слепой")
        return 0 if ok else 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
