import json, collections, re

SNAP = r"C:\Users\armag\projects\events-map\public\data\events.json"
OUT  = r"C:\Users\armag\projects\events-map\scripts\data\dot-1177-centroid-queue.json"
d = json.load(open(SNAP, encoding="utf-8"))
cards = d["cards"] if "cards" in d else d["events"]
print("снимок:", d.get("generated_at"), "| карточек:", len(cards))

bycity = collections.defaultdict(list)
for c in cards:
    bycity[(c.get("city") or "")].append(c)

ARB = re.compile(r"\d|[A-Za-zА-Яа-я]{4,}\s+(st|str|street|road|rd|ave|avenue|jalan|jl\.?|soi|đ\.|duong|đường)", re.I)
queue, stats = [], []
for city, lst in bycity.items():
    pts = collections.Counter((round(c["lat"], 5), round(c["lng"], 5)) for c in lst if c.get("lat") is not None)
    if not pts: continue
    (plat, plng), n = pts.most_common(1)[0]
    if n < 5: continue
    onpt = [c for c in lst if c.get("lat") is not None and round(c["lat"], 5) == plat and round(c["lng"], 5) == plng]
    withaddr = [c for c in onpt if (c.get("address") or "").strip()]
    arb = [c for c in withaddr if ARB.search(c["address"])]
    stats.append((n, city, len(withaddr), len(arb)))
    for c in onpt:
        queue.append({
            "id": c["id"], "city": city, "title": c.get("title"),
            "lat": plat, "lng": plng, "address": c.get("address") or "",
            "has_street_hint": bool(ARB.search(c.get("address") or "")),
            "start_date": c.get("start_date"), "recurrence": bool(c.get("recurrence")),
        })

stats.sort(reverse=True)
print("\nгород | карточек на модальной точке | с адресом | с уликой улицы:")
for n, city, wa, ar in stats:
    print(f"  {city[:32]:34s} {n:3d} | {wa:3d} | {ar:3d}")
print("\nитог: точек-фолбэков", len(stats), "| карточек в них", len(queue),
      "| с непустым адресом", sum(1 for q in queue if q["address"]),
      "| с уликой улицы (кандидат на ремонт)", sum(1 for q in queue if q["has_street_hint"]))
json.dump({"snapshot": d.get("generated_at"), "generated_by": "dot-1177",
           "note": "карточки на модальной точке города (>=5 карточек) — кандидаты на центровой фолбэк; apply только после снятия 402",
           "cities": [{"city": c, "n": n, "with_addr": wa, "street_hint": ar} for n, c, wa, ar in stats],
           "queue": queue}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("очередь записана:", OUT)
