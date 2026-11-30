"""1181b: Nominatim-арбитр по ИМЕНИ ПЛОЩАДКИ для вьетнамских карточек на центровом фолбэке.
Пауза 1.6 с (питфол: частые запросы → молчаливый []). Печатает кандидатов с классом/округом.
"""
import json, time, urllib.request, urllib.parse

UA = "hermes-dot-events/1.0"
NAMES = [
    ("Leo Arabica", "Nha Trang"),
    ("SeaShell cafe", "Nha Trang"),
    ("VICE bar", "Nha Trang"),
    ("ACE Hub", "Da Nang"),
    ("Alam Cafe", "Nha Trang"),
    ("BLACK TEAM pickleball", "Da Nang"),
    ("Te Be cocktail bar", "Nha Trang"),
    ("My An", "Da Nang"),
]

def q(name):
    url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode({
        "q": name, "format": "jsonv2", "countrycodes": "vn", "limit": 3, "addressdetails": 1})
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.load(r)

for name, city in NAMES:
    try:
        res = q(name)
    except Exception as e:
        print(f"{name!r:32} ОШИБКА {e}")
        time.sleep(1.6)
        continue
    if not res:
        print(f"{name!r:32} []")
    for r in res:
        a = r.get("address", {})
        print(f"{name!r:32} {r.get('lat')},{r.get('lon')} {r.get('class')}/{r.get('type')} | "
              f"{r.get('display_name','')[:90]}")
    time.sleep(1.6)
