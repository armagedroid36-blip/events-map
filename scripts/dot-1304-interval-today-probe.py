import json, re, sys, os, urllib.request, datetime

TODAY = datetime.date(2026, 12, 6)
BASE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36"}

def get(url, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")

snap = json.loads(get(BASE + "/data/events.json"))
cards = snap.get("cards") or snap.get("events") or []
print("снимок:", snap.get("generated_at"), "карточек:", len(cards))

def d(s):
    try:
        return datetime.date.fromisoformat(str(s)[:10])
    except Exception:
        return None

BALI = {"убуд","чангu","чангу","печату","кута","семиньяк","санур","денпасар","джимбаран",
        "табанан","легиан","амед","сидемен","ловина","керобокан","беноа","унгасан","сукавати",
        "чандидаса","кутух","тегалаланг","далунг","переренан","чемаги","бали"}
CY = {"никосия","лимасол","ларнака","пафос","ая-напа","протарас","паралимни","фамагуста","кипр"}

def hub(city):
    c = (city or "").lower().split(",")[0].strip()
    if "дананг" in c: return "da-nang"
    if "нячанг" in c: return "nha-trang"
    if c in BALI or "бали" in (city or "").lower(): return "bali"
    if c in CY:
        return {"никосия":"nicosia","лимасол":"limassol","ларнака":"larnaca","пафос":"paphos"}.get(c, "cyprus")
    return None

# многодневные: start < today <= end, без повтора
mult = []
for c in cards:
    if c.get("recurrence"):
        continue
    s, e = d(c.get("start_date")), d(c.get("end_date"))
    if s and e and s < TODAY <= e:
        mult.append(c)
print("многодневных в середине интервала сегодня:", len(mult))

# today-страницы
sm = get(BASE + "/sitemap.xml")
urls = re.findall(r"<loc>([^<]+)</loc>", sm)
today_urls = [u for u in urls if "/today/" in u]
hubs = {}
for u in today_urls:
    m = re.search(r"mypins\.site/(?:en/)?([a-z-]+)/today/", u)
    if m and "/en/" not in u:
        hubs[m.group(1)] = u
print("today-страниц:", len(today_urls), "RU-хабов:", sorted(hubs))

html_cache = {}
def day_ids(h):
    if h in html_cache: return html_cache[h]
    u = hubs.get(h)
    if not u:
        html_cache[h] = None
        return None
    html = get(u)
    cut = len(html)
    for marker in ("Ближайшие", "Следующие 7", "Next 7", "Upcoming"):
        i = html.find(marker)
        if i > 0:
            cut = min(cut, i)
    seg = html[:cut]
    ids = set(re.findall(r"/event/([0-9a-f]{8})", seg))
    html_cache[h] = ids
    return ids

missing, checked = [], 0
from collections import Counter
bycity = Counter()
for c in mult:
    h = hub(c.get("city"))
    ids = day_ids(h) if h else None
    if ids is None:
        missing.append((c.get("id","")[:8], c.get("title") or c.get("title_ru"), c.get("city"), "НЕТ СТРАНИЦЫ"))
        continue
    checked += 1
    bycity[h] += 1
    if c.get("id","")[:8] not in ids:
        missing.append((c.get("id","")[:8], (c.get("title") or c.get("title_ru") or "")[:50], c.get("city"), h))
print("проверено на today-страницах:", checked, dict(bycity))
print("НЕ ПОКАЗАНО:", len(missing))
for m in missing:
    print("  ", m)

if "--ctl" in sys.argv or os.environ.get("CONTROL") == "1":
    h = "bali" if "bali" in hubs else sorted(hubs)[0]
    ids = day_ids(h)
    print("КОНТРОЛЬ: страница", h, "ссылок", len(ids) if ids else None,
          "| подставной uuid '0000ffff' в списке:", ids is not None and "0000ffff" in ids)
    # контроль слепоты: синтетическая многодневка с несуществующим id
    fake = {"id": "0000ffff-0000-0000-0000-000000000000", "title": "КОНТРОЛЬ-СИНТЕТИКА",
            "start_date": "2026-12-01", "end_date": "2026-12-10", "city": "Убуд, Бали"}
    h2 = hub(fake["city"]); ids2 = day_ids(h2)
    print("КОНТРОЛЬ2: синтетика увидена как 'не показано':", fake["id"][:8] not in (ids2 or set()), "(хаб", h2, ")")
