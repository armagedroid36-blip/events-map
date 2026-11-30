import json, collections, math, sys

SNAP = r"C:\Users\armag\projects\events-map\public\data\events.json"
d = json.load(open(SNAP, encoding="utf-8"))
cards = d.get("cards") or d.get("events") or []
print("карточек в снимке:", len(cards), "| generated_at:", d.get("generated_at"))

# известные центровые константы (город/район) — фолбэк-пины
CENTERS = {
    "Нячанг": (12.2388, 109.1967), "Дананг": (16.0544, 108.2022),
    "Денпасар": (-8.6705, 115.2126), "Убуд": (-8.5070, 115.2625),
    "Чангу": (-8.6478, 115.1385), "Кута": (-8.7210, 115.1686),
    "Семиньяк": (-8.6913, 115.1580), "Санур": (-8.6900, 115.2600),
    "Джимбаран": (-8.7900, 115.1650), "Никосия": (35.1856, 33.3823),
    "Лимасол": (34.7071, 33.0226), "Ларнака": (34.9182, 33.6228),
    "Пафос": (34.7754, 32.4245), "Ая-Напа": (34.9889, 34.0000),
    "Протарас": (35.0130, 34.0540), "Паралимни": (35.0395, 33.9835),
    "Фамагуста": (35.1250, 33.9430),
}
def km(a, b, c, e):
    if None in (a, b, c, e): return 1e9
    p = math.pi/180
    return 6371*math.acos(min(1, math.sin(a*p)*math.sin(c*p)+math.cos(a*p)*math.cos(c*p)*math.cos((e-b)*p)))

withgeo = [c for c in cards if c.get("lat") is not None and c.get("lng") is not None]
print("с координатами:", len(withgeo))

# 1) сколько карточек стоят ровно на центровой константе (<=130 м) при наличии координат
fb = collections.Counter()
for c in withgeo:
    for name, (la, ln) in CENTERS.items():
        if km(c["lat"], c["lng"], la, ln) <= 0.13:
            fb[name] += 1
            break
print("на центровой константе (<=130 м):", sum(fb.values()), dict(fb.most_common(8)))

# 2) точки, на которых висит много карточек РАЗНЫХ названий
pts = collections.defaultdict(list)
for c in withgeo:
    pts[(round(c["lat"], 4), round(c["lng"], 4))].append(c)
heavy = sorted(((len(v), k) for k, v in pts.items()), reverse=True)[:8]
print("\nтоп общих точек (кол-во карточек | координаты | города | пример названий):")
for n, k in heavy:
    v = pts[k]
    cities = sorted({(c.get("city") or "?") for c in v})
    titles = [ (c.get("title") or "")[:38] for c in v[:2] ]
    print(f"  {n:3d} | {k[0]},{k[1]} | {cities[:3]} | {titles}")

# 3) подозрение на фолбэк: точка, где >=5 карточек и ВСЕ в пределах 0.3 км от центровой константы
susp = [(n, k) for n, k in heavy if n >= 5 and any(km(k[0], k[1], la, ln) <= 0.5 for la, ln in CENTERS.values())]
print("\nкрупных точек у города-константы:", len(susp))
