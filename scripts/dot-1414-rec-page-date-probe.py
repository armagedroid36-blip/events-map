import json, re, urllib.request, ssl, datetime, random, html

SNAP = r"C:\Users\armag\AppData\Local\Temp\dot1412-full.json"
TODAY = "2026-12-11"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36"}

data = json.load(open(SNAP, encoding="utf-8"))
cards = data["cards"]
def live(c):
    if c.get("recurrence"): return True
    end = c.get("end_date") or c.get("start_date") or ""
    return end >= TODAY

def dow(iso):
    y, m, d = map(int, iso.split("-"))
    return datetime.date(y, m, d).isoweekday()

def add(iso, n):
    y, m, d = map(int, iso.split("-"))
    return (datetime.date(y, m, d) + datetime.timedelta(days=n)).isoformat()

def next_occ(ev):
    r = ev.get("recurrence") or None
    first = ev.get("start_date") or ""
    if not r or not first: return first or TODAY
    frm = max(first, TODAY)
    end = ev.get("end_date") or ""
    horizon = end if (end and end >= TODAY) else add(TODAY, 90)
    d = frm; g = 0
    while d <= horizon and g < 10000:
        if r.get("freq") == "daily": return d
        if dow(d) in (r.get("days") or []): return d
        d = add(d, 1); g += 1
    return first

recs = [c for c in cards if live(c) and c.get("recurrence")]
random.seed(1414)
sample = random.sample(recs, min(14, len(recs)))
onet = [c for c in cards if live(c) and not c.get("recurrence") and (c.get("start_date") or "") > TODAY]
sample += random.sample(onet, 3)

def get(url):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:
        return 0, str(e)

ok = bad = 0
print("TODAY", TODAY, "| живых", sum(1 for c in cards if live(c)), "| регулярных", len(recs), "| выборка", len(sample))
for c in sample:
    cid = c["id"][:8]
    slug = c.get("slug") or c.get("slug_ru") or ""
    url = f"https://mypins.site/event/{c['id']}/{slug}/" if slug else f"https://mypins.site/event/{c['id']}/"
    st, body = get(url)
    exp = next_occ(c)
    got = None
    for m in re.finditer(r'"@type"\s*:\s*"Event".{0,4000}?"startDate"\s*:\s*"([^"]+)"', body, re.S):
        got = m.group(1)[:10]; break
    if got is None:
        for m in re.finditer(r'"startDate"\s*:\s*"([^"]+)"', body):
            got = m.group(1)[:10]; break
    verdict = "OK" if got == exp else "MISMATCH"
    if verdict == "OK": ok += 1
    else: bad += 1
    rec = c.get("recurrence")
    print(f"{cid} {verdict} http={st} page={got} calc={exp} rec={json.dumps(rec, ensure_ascii=False) if rec else '-'} end={c.get('end_date')}")
print("ИТОГ: OK", ok, "| MISMATCH", bad)
# CONTROL: несуществующий адрес
st, _ = get("https://mypins.site/event/00000000-0000-0000-0000-000000000000/no-such-1414/")
print("CONTROL", st)
