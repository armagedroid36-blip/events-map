"""dot-1152b: пустые посадочные ГОРОД/КАТЕГОРИЯ с self-canonical. 0 запросов к базе."""
import re, urllib.request, concurrent.futures as cf
from urllib.parse import urljoin
from collections import Counter

BASE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (compatible; hermes-dot-events/1.0)"}
CITIES = {"bali", "cyprus", "da-nang", "nha-trang", "singapore", "manila", "bangkok",
          "jakarta", "phuket", "kuala-lumpur", "hoi-an", "hanoi", "moscow", "spain", "italy"}
CATS = {"concert", "exhibition", "festival", "food", "lecture", "sport", "theatre",
        "tour", "show", "conference", "party", "market", "kids", "cinema", "music",
        "standup", "workshop", "yoga", "networking", "excursion", "meetup", "education"}

def get(url, timeout=25):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return r.status, r.read().decode("utf-8", "replace")

def norm(u):
    u = u.split("#")[0].split("?")[0]
    return u if u.endswith("/") else u + "/"

PAT = re.compile(r"^/(?:en/)?([a-z\-]+)/([a-z\-]+)/$")

def is_category(url):
    m = PAT.match(url.replace(BASE, ""))
    return bool(m) and m.group(1) in CITIES and m.group(2) in CATS

CASES = [("/bali/exhibition/", True), ("/en/bali/lecture/", True), ("/bali/", False),
         ("/event/x/", False), ("/en/event/x/", False), ("/blog/kuda-shodit-v-nyachange/", False)]
ctl = sum(is_category(BASE + p) == e for p, e in CASES)
print(f"КОНТРОЛЬ: {ctl}/{len(CASES)}")

st, sm = get(BASE + "/sitemap.xml")
urls = [norm(u) for u in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm)]
cats = [u for u in urls if is_category(u)]
print(f"sitemap: {st}, {len(urls)} URL, категорийных {len(cats)}")

def probe(u):
    try:
        st, html = get(u)
    except Exception as e:
        return (u, 0, "", 0)
    m = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', html, re.I)
    can = norm(urljoin(u, m.group(1))) if m else ""
    links = set(re.findall(r'href=["\']((?:https://mypins\.site)?/(?:en/)?event/[^"\'#?]+)', html, re.I))
    return (u, st, can, len(links))

with cf.ThreadPoolExecutor(max_workers=14) as ex:
    res = list(ex.map(probe, cats))

err = [r for r in res if r[1] != 200]
empty = [r for r in res if r[1] == 200 and r[3] == 0]
self_canon_empty = [r for r in empty if r[2] == r[0]]
alias_empty = [r for r in empty if r[2] and r[2] != r[0]]
print(f"прочитано {len(res)}, ошибок {len(err)} | без событий {len(empty)}: self-canonical {len(self_canon_empty)}, алиас {len(alias_empty)}")
for r in self_canon_empty:
    print("  ДЕФЕКТ", r[0])
for r in alias_empty[:10]:
    print("  алиас ", r[0], "->", r[2])
print("ИТОГ:", "ДЕФЕКТОВ 0" if not self_canon_empty and ctl == len(CASES) else f"дефектов {len(self_canon_empty)}")
