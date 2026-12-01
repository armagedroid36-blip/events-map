"""1191: JSON-LD location страницы события против карточки (адрес/город/координаты).

0 запросов к базе: локальный снимок public/data/events.json + sitemap прода + HTML.
Класс: location.Place в seo-prerender.mjs:1987 — name=place||city,
addressLocality=city, streetAddress=place (адрес карточки), geo из lat/lng.
Проверяем: город = city карточки, улица есть ровно когда есть адрес,
гео = координаты карточки, нет кириллицы на EN-странице, name не пустой.
"""
import re, json, gzip, random, sys, urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
CYR = re.compile(r'[А-Яа-яЁё]')


def get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    r = urllib.request.urlopen(req, timeout=timeout)
    d = r.read()
    if r.headers.get("Content-Encoding") == "gzip":
        d = gzip.decompress(d)
    return r.status, d.decode("utf-8", "ignore")


LD_RE = re.compile(r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.S | re.I)


def jsonld_blocks(h):
    out = []
    for m in LD_RE.finditer(h):
        try:
            out.append(json.loads(m.group(1).strip()))
        except Exception:
            pass
    return out


def walk_events(node, acc):
    if isinstance(node, list):
        for x in node:
            walk_events(x, acc)
    elif isinstance(node, dict):
        t = node.get("@type")
        ts = t if isinstance(t, list) else [t]
        if any(x == "Event" for x in ts):
            acc.append(node)
        for k in ("@graph", "itemListElement", "item", "mainEntity"):
            if k in node:
                walk_events(node[k], acc)
    return acc


def norm_city(c):
    s = str(c or "").strip()
    s = re.sub(r',\s*(Кипр|Cyprus)$', '', s, flags=re.I).strip()
    return s.lower()


def compare(loc, card, lang):
    """Расхождения между location JSON-LD и карточкой (пусто = совпало)."""
    probs = []
    if not isinstance(loc, dict):
        return ["no-location"]
    cyr_ok = lang != "en"
    name = str(loc.get("name") or "").strip()
    if not name:
        probs.append("name-empty")
    addr = loc.get("address") if isinstance(loc.get("address"), dict) else {}
    loc_city = norm_city(addr.get("addressLocality"))
    card_city = norm_city(card.get("city"))
    # EN-страницы локализуют город (cityLabel(lang='en') -> латиница), поэтому
    # точное сравнение города возможно только на RU; на EN проверяем «не пусто, без кириллицы».
    if cyr_ok:
        if card_city and loc_city != card_city:
            probs.append(f"city:{card_city}!={loc_city}")
    else:
        if not loc_city:
            probs.append("city-empty")
        elif CYR.search(loc_city):
            probs.append("city-cyr-on-en")
    street = str(addr.get("streetAddress") or "").strip()
    card_addr = str(card.get("address") or "").strip()
    if card_addr and not street:
        probs.append("street-missing")
    if not card_addr and street:
        probs.append(f"street-extra:{street[:30]}")
    if street and not cyr_ok and CYR.search(street):
        probs.append("street-cyr-on-en")
    # гео
    geo = loc.get("geo") if isinstance(loc.get("geo"), dict) else None
    clat, clng = card.get("lat"), card.get("lng")
    has_card_geo = (
        clat is not None and clng is not None
        and not (float(clat) == 0 and float(clng) == 0)
        and abs(float(clat)) <= 90 and abs(float(clng)) <= 180
    )
    if has_card_geo:
        if not geo:
            probs.append("geo-missing")
        else:
            try:
                glat, glng = float(geo.get("latitude")), float(geo.get("longitude"))
                if abs(glat - float(clat)) > 1e-6 or abs(glng - float(clng)) > 1e-6:
                    probs.append(f"geo:{clat},{clng}!={glat},{glng}")
            except Exception:
                probs.append("geo-unparsable")
    elif geo:
        probs.append("geo-extra")
    # RU: улица должна совпадать с адресом карточки (EN — перевод, сверка только на кириллицу)
    # Кипр: код убирает страну из streetAddress (она уходит в addressCountry=CY) —
    # сравниваем улицу после той же нормализации, иначе 2 ложных «street-diff».
    def _strip_ctry(x):
        return re.sub(r',\s*(Кипр|Cyprus)$', '', x.strip(), flags=re.I).strip()
    if lang != "en" and card_addr and street and _strip_ctry(card_addr) != _strip_ctry(street):
        probs.append(f"street-diff:{card_addr[:30]}!={street[:30]}")
    return probs


# --- контроль сенсора ---
CTL = [
    ({"@type": "Place", "name": "X", "address": {"addressLocality": "Никосия", "streetAddress": "X, Никосия"},
      "geo": {"latitude": 35.1, "longitude": 33.2}},
     {"city": "Никосия, Кипр", "address": "X, Никосия", "lat": 35.1, "lng": 33.2}, "ru", []),
    ({"@type": "Place", "name": "Bali", "address": {"addressLocality": "Bali"}},
     {"city": "Убуд, Бали", "address": "", "lat": None, "lng": None}, "ru", ["city:убуд, бали!=bali"]),
    ({"@type": "Place", "name": "Jl. X", "address": {"addressLocality": "Ubud, Bali", "streetAddress": "Jl. X"},
      "geo": {"latitude": -8.5, "longitude": 115.2}},
     {"city": "Убуд, Бали", "address": "Jl. X", "lat": -8.5, "lng": 115.2}, "en", []),
    ({"@type": "Place", "name": "Jl. X", "address": {"addressLocality": "Убуд", "streetAddress": "Jl. X"},
      "geo": {"latitude": -8.6, "longitude": 115.2}},
     {"city": "Убуд", "address": "Jl. X", "lat": -8.5, "lng": 115.2}, "ru", ["geo:-8.5,115.2!=-8.6,115.2"]),
    ({"@type": "Place", "name": "Y", "address": {"addressLocality": "Ubud", "streetAddress": "Убуд, улица"},
      "geo": {"latitude": -8.5, "longitude": 115.2}},
     {"city": "Убуд", "address": "Убуд, улица", "lat": -8.5, "lng": 115.2}, "en", ["street-cyr-on-en"]),
    ({"@type": "Place", "name": "Y", "address": {"addressLocality": "Убуд", "streetAddress": "Y"},
      "geo": {"latitude": -8.5, "longitude": 115.2}},
     {"city": "Убуд", "address": "", "lat": -8.5, "lng": 115.2}, "ru", ["street-extra:Y"]),
]
ok = 0
for loc, card, lang, exp in CTL:
    got = compare(loc, card, lang)
    if got == exp:
        ok += 1
    else:
        print("CTL FAIL exp", exp, "got", got)
print(f"CONTROL {ok}/{len(CTL)}", "PASS" if ok == len(CTL) else "FAIL")
if ok != len(CTL):
    sys.exit(2)

snap = json.load(open("public/data/events.json", encoding="utf-8"))
cards = {c["id"]: c for c in snap["cards"]}
print("snapshot", snap.get("generated_at"), "cards", len(cards))

st, sm = get("https://mypins.site/sitemap.xml")
urls = [u for u in re.findall(r'<loc>(.*?)</loc>', sm) if "/event/" in u]
ru, en = [], []
for u in urls:
    m = re.search(r'/event/([0-9a-f-]{36})/', u)
    if not m or m.group(1) not in cards:
        continue
    (en if "/en/" in u else ru).append((u, cards[m.group(1)]))
print("sitemap", len(urls), "| RU", len(ru), "| EN", len(en))

random.seed(1191)
res = {"OK": 0, "CITY": 0, "GEO": 0, "STREET": 0, "NOEV": 0, "ERR": 0}
probs_all = {}
for lang, pool in (("ru", ru), ("en", en)):
    for u, card in random.sample(pool, min(30, len(pool))):
        try:
            stc, h = get(u)
        except Exception as e:
            res["ERR"] += 1
            print("ERR", u, repr(e)[:50])
            continue
        evs = []
        for b in jsonld_blocks(h):
            walk_events(b, evs)
        if not evs:
            past = bool(re.search(r'Событие прошло|Event has ended', h, re.I))
            res["NOEV"] += 1
            if not past:
                print("NOEV (НЕ прошлое!)", u)
            continue
        probs = compare(evs[0].get("location"), card, lang)
        if not probs:
            res["OK"] += 1
            continue
        for p in probs:
            key = p.split(":")[0]
            res[key] = res.get(key, 0) + 1
            probs_all.setdefault(key, []).append((u, p))
        print("PROB", lang, probs, "|", u, "|", card.get("title")[:40])

print("RESULT", res)
for k, v in probs_all.items():
    print("--", k, len(v))
    for u, p in v[:5]:
        print("   ", p[:90], "|", u)
