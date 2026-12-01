"""1190: JSON-LD startDate страницы события против start_date/start_time карточки.

0 запросов к базе: локальный снимок public/data/events.json + sitemap прода + HTML.
Класс: поисковик получает startDate, собранный из карточки (seo-prerender:1982)
`${sd}T${start_time}`; проверяем, что дата/время на странице = дата/время карточки.
"""
import re, json, gzip, random, sys, urllib.request, datetime

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")


def get(url, timeout=25):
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


def compare(card, sd):
    """Вернуть список расхождений (пусто = совпало)."""
    probs = []
    if not sd:
        return ["no-startDate"]
    s = str(sd)
    date_part = s[:10]
    time_part = ""
    m = re.search(r'T(\d{2}:\d{2})', s)
    if m:
        time_part = m.group(1)
    st = card.get("start_time")
    st = st[:5] if isinstance(st, str) and len(st) >= 5 else None
    if not card.get("recurrence"):
        if date_part != card["start_date"]:
            probs.append(f"date:{card['start_date']}!={date_part}")
    # время
    if st and time_part != st:
        probs.append(f"time:{st}!={time_part or 'none'}")
    if not st and time_part:
        probs.append(f"time-extra:{time_part}")
    return probs


# --- контроль сенсора ---
CTL = [
    ({"start_date": "2026-12-05", "start_time": "19:00", "recurrence": None}, "2026-12-05T19:00", []),
    ({"start_date": "2026-12-05", "start_time": "19:00", "recurrence": None}, "2026-12-06T19:00", ["date:2026-12-05!=2026-12-06"]),
    ({"start_date": "2026-12-05", "start_time": "19:00", "recurrence": None}, "2026-12-05T20:00", ["time:19:00!=20:00"]),
    ({"start_date": "2026-12-05", "start_time": "19:00", "recurrence": None}, "2026-12-05", ["time:19:00!=none"]),
    ({"start_date": "2026-12-05", "start_time": None, "recurrence": None}, "2026-12-05T19:00", ["time-extra:19:00"]),
    ({"start_date": "2026-12-05", "start_time": None, "recurrence": None}, "2026-12-05", []),
    ({"start_date": "2026-08-30", "start_time": None, "recurrence": {"freq": "daily"}}, "2026-12-01", []),
    ({"start_date": "2026-12-05", "start_time": "19:00", "recurrence": None}, None, ["no-startDate"]),
]
ok = 0
for card, sd, exp in CTL:
    got = compare(card, sd)
    if got == exp:
        ok += 1
    else:
        print("CTL FAIL exp", exp, "got", got)
print(f"CONTROL {ok}/{len(CTL)}", "PASS" if ok == len(CTL) else "FAIL")
if ok != len(CTL):
    sys.exit(2)

snap = json.load(open("public/data/events.json", encoding="utf-8"))
cards = {c["id"]: c for c in snap["cards"]}
today = datetime.date.today().isoformat()
print("snapshot", snap.get("generated_at"), "cards", len(cards), "today", today)

st, sm = get("https://mypins.site/sitemap.xml")
urls = [u for u in re.findall(r'<loc>(.*?)</loc>', sm) if "/event/" in u]
# только RU-адреса событий, у которых карточка есть в снимке
pool = []
for u in urls:
    m = re.search(r'/event/([0-9a-f-]{36})/', u)
    if not m or "/en/" in u:
        continue
    if m.group(1) in cards:
        pool.append((u, cards[m.group(1)]))
print("sitemap", len(urls), "| RU event+card", len(pool))

random.seed(1190)
sample = random.sample(pool, min(80, len(pool)))
res = {"OK": 0, "DATE": 0, "TIME": 0, "NOEV": 0, "ERR": 0, "REC_OK": 0}
for u, card in sample:
    try:
        stc, h = get(u, timeout=20)
    except Exception as e:
        res["ERR"] += 1
        print("ERR", u, repr(e)[:60])
        continue
    evs = []
    for b in jsonld_blocks(h):
        walk_events(b, evs)
    if not evs:
        past = bool(re.search(r'Событие прошло|Event has ended', h, re.I))
        if past:
            res["NOEV"] += 1
        else:
            res["NOEV_ACTIVE"] = res.get("NOEV_ACTIVE", 0) + 1
            print("NOEV (НЕ прошлое!)", u, card.get("start_date"), card.get("title")[:40])
        continue
    sd = evs[0].get("startDate")
    probs = compare(card, sd)
    if not probs:
        res["REC_OK" if card.get("recurrence") else "OK"] += 1
    else:
        for p in probs:
            if p.startswith("date"):
                res["DATE"] += 1
            elif p.startswith("time"):
                res["TIME"] += 1
        print("PROB", p if probs else "", u, "|", card.get("title")[:45], "| card", card.get("start_date"), card.get("start_time"), "| ld", sd)

print("RESULT", res, "checked", len(sample))
