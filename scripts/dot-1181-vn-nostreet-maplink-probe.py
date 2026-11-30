"""1181: вьетнамские карточки на центровом фолбэке БЕЗ улицы в адресе.
Источник данных: прод-снимок public/data/events.json (0 запросов к базе, 402).
Ищем в description/website поста TG карт-ссылки (maps.app.goo.gl, /maps/, ?q=) и
печатаем их — координаты разрешаются отдельным шагом (только для живых карточек).
"""
import json, io, re, sys

SNAP = "public/data/events.json"
CENTERS = {
    "Нячанг": (12.2388, 109.1967),
    "Дананг": (16.0544, 108.2022),
}
TOL = 0.0012  # ~130 м

MAPLINK = re.compile(r"https?://(?:maps\.app\.goo\.gl|goo\.gl/maps|www\.google\.[a-z.]+/maps|maps\.google\.[a-z.]+)[^\s)\"'<>]*")

def near(lat, lng, c):
    return abs(lat - c[0]) <= TOL and abs(lng - c[1]) <= TOL

def has_street(addr):
    a = (addr or "").lower()
    return bool(re.search(r"\d", a)) or bool(re.search(r"(đ\.|duong|đường|street|str\.|phố|khu|tổ)", a))

def main():
    d = json.load(io.open(SNAP, encoding="utf-8"))
    cards = d.get("cards") or d.get("events") or []
    print("снимок:", d.get("generated_at"), "карточек:", len(cards))
    rows = []
    for ev in cards:
        city = (ev.get("city") or "").split(",")[0].strip()
        if city not in CENTERS:
            continue
        lat, lng = ev.get("lat"), ev.get("lng")
        if lat is None or lng is None:
            continue
        if not near(float(lat), float(lng), CENTERS[city]):
            continue
        addr = ev.get("address") or ""
        if has_street(addr):
            continue
        text = " ".join(str(ev.get(k) or "") for k in ("description", "address", "website", "title"))
        links = MAPLINK.findall(text)
        rows.append((ev.get("id", "")[:8], city, (ev.get("title") or "")[:42], addr[:40], len(links), links[:2]))
    print("кандидатов на центровом фолбэке без улицы:", len(rows))
    withlink = [r for r in rows if r[4]]
    print("из них с карт-ссылкой:", len(withlink))
    for r in rows:
        print(" | ".join([r[0], r[1], r[2], r[3], "links=%d" % r[4], ",".join(r[5])]))
    out = "scripts/data/dot-1181-vn-nostreet-maplinks.json"
    json.dump([{"id": r[0], "city": r[1], "title": r[2], "address": r[3], "links": r[5]} for r in rows],
              io.open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("записано:", out)

if __name__ == "__main__":
    main()
