import re, urllib.request, gzip, random

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    r = urllib.request.urlopen(req, timeout=timeout)
    data = r.read()
    if r.headers.get("Content-Encoding") == "gzip":
        data = gzip.decompress(data)
    return r.status, data.decode("utf-8", "ignore")

s, sm = get("https://mypins.site/sitemap.xml")
urls = re.findall(r'<loc>(.*?)</loc>', sm)
CITIES = {"bali","cyprus","da-nang","nha-trang","larnaca","limassol","nicosia","paphos"}
CATS = {"cinema","concert","exhibition","festival","food","lecture","market","meetup","music","party",
        "performance","show","sport","theatre","tour","workshop","yoga","speaking","education"}
land = []
for u in urls:
    p = u.replace("https://mypins.site","").strip("/").split("/")
    if len(p)==2 and p[0] in CITIES and p[1] in CATS:
        land.append(u)
print("category landings:", len(land))
random.seed(1189)
sample = random.sample(land, min(45, len(land)))
usd_pages = 0; mixed_pages = 0; price_pages = 0; bad = 0
for u in sample:
    try:
        st, h = get(u)
    except Exception as e:
        bad += 1; print("ERR", u, e); continue
    n_usd = len(re.findall(r'\bUSD\b', h))
    has_mixed = "Цены различаются по событиям" in h
    has_price = bool(re.search(r'(Вход|Цена|от)\s', h)) or "₫" in h or "IDR" in h or "€" in h
    if n_usd: usd_pages += 1; print("USD", n_usd, u)
    if has_mixed: mixed_pages += 1; print("MIXED", u)
    if has_price: price_pages += 1
print(f"checked {len(sample)}: usd_pages {usd_pages}, mixed_pages {mixed_pages}, price_pages {price_pages}, errors {bad}")
# контроль: страница с заведомо известной валютой — цена с кодом
for u in ["https://mypins.site/da-nang/yoga/","https://mypins.site/nha-trang/workshop/","https://mypins.site/limassol/theatre/"]:
    try:
        st,h = get(u)
        m = re.findall(r'([0-9][0-9  ,.]{2,})\s*(VND|IDR|EUR|₫|€)', h)
        print(u, st, "pricecodes", m[:3], "USD", len(re.findall(r'\bUSD\b',h)))
    except Exception as e:
        print(u, "ERR", e)
