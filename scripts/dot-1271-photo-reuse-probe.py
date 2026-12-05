#!/usr/bin/env python3
"""dot-1271: повторное использование ОДНОГО фото разными событиями снимка.

Класс: одному событию досталось фото другого (чужая картинка на карточке).
Симптом — один и тот же URL в photos у событий разных городов/дат.
Ложные срабатывания (серии, один клуб) отделяются по городу и дате.

0 запросов к базе: читает локальный снимок витрины.
CONTROL=1 подмешивает синтетическую пару «разные города, одно фото».
"""
import json
import os
import sys
from collections import defaultdict
from urllib.parse import urlparse, unquote

SNAP = os.path.join(os.environ.get("LOCALAPPDATA", "."), "Temp", "dot1271-full.json")


def load(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    cards = d.get("cards") or d.get("events") or []
    return d.get("generated_at"), cards


def photo_urls(card):
    ph = card.get("photos") or []
    out = []
    for p in ph:
        if isinstance(p, str):
            out.append(p)
        elif isinstance(p, dict):
            u = p.get("url") or p.get("src")
            if u:
                out.append(u)
    return [u for u in out if isinstance(u, str) and u.startswith("http")]


def norm(u):
    """Убрать query-хвосты ресайзеров (wsrv.nl) — там ?url= несёт настоящий адрес."""
    pr = urlparse(u)
    if "wsrv.nl" in pr.netloc:
        q = unquote(pr.query)
        for part in q.split("&"):
            if part.startswith("url="):
                return norm(unquote(part[4:]))
    return f"{pr.netloc}{pr.path}"


def main():
    gen, cards = load(SNAP)
    groups = defaultdict(list)
    for c in cards:
        for u in photo_urls(c):
            groups[norm(u)].append(c)

    control = os.environ.get("CONTROL") == "1"
    if control:
        a = dict(cards[0])
        b = dict(cards[1])
        a["id"], b["id"] = "SYNTH-A", "SYNTH-B"
        a["city"], b["city"] = "Синтетика-А, Кипр", "Синтетика-Б, Бали"
        a["start_date"], b["start_date"] = "2026-12-10", "2027-03-01"
        a["photos"] = b["photos"] = ["https://ctl.example/ctrl-photo.jpg"]
        groups[norm("https://ctl.example/ctrl-photo.jpg")] = [a, b]

    multi = {k: v for k, v in groups.items() if len({c["id"] for c in v}) > 1}
    same_city = []
    cross_city = []
    for u, v in multi.items():
        uniq = {c["id"]: c for c in v}
        cities = {c.get("city") for c in uniq.values()}
        if len(cities) > 1:
            cross_city.append((u, list(uniq.values())))
        else:
            same_city.append((u, list(uniq.values())))

    print(f"снимок: {gen}, карточек {len(cards)}, с фото URL {sum(1 for c in cards if photo_urls(c))}")
    print(f"уникальных фото URL {len(groups)}; URL у 2+ событий {len(multi)}")
    print(f"  одно фото у событий ОДНОГО города (серии/площадка): {len(same_city)}")
    print(f"  одно фото у событий РАЗНЫХ городов (кандидат в чужие фото): {len(cross_city)}")
    for u, v in cross_city[:25]:
        print("CROSS:", u[:90])
        for c in v[:4]:
            print("   ", c["id"][:8], c.get("city"), c.get("start_date"), (c.get("title_ru") or c.get("title") or "")[:60])
    if control:
        got = any(c["id"].startswith("SYNTH") for _, v in multi.items() for c in v)
        print("КОНТРОЛЬ:", "PASS" if got and cross_city else "FAIL")
        return 0 if got else 9
    return 4 if cross_city else 0


if __name__ == "__main__":
    sys.exit(main())
