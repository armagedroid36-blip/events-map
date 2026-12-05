#!/usr/bin/env python3
# Единственный вопрос: у СЕРИЙНЫХ живых карточек (recurrence, start_date в прошлом)
# печатает ли страница ПРЕДСТОЯЩУЮ дату или прошедшую? Смотрим JSON-LD startDate,
# маркер event-past и ближайшее вхождение по правилу (1:1 с src/lib/recurrence.ts).
import json, re, sys, urllib.request, datetime, random

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"}
def get(url, t=25):
    r = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(r, timeout=t) as f:
        return f.read().decode("utf-8", "replace")

def next_occ(ev, today):
    rule = ev.get("recurrence") or {}
    if not isinstance(rule, dict) or not rule:
        return None
    freq = rule.get("freq")
    start = datetime.date.fromisoformat(ev["start_date"])
    if freq == "daily":
        return today if start <= today else start
    if freq == "weekly":
        days = rule.get("days") or []
        if not days:
            return None
        for i in range(0, 15):
            d = today + datetime.timedelta(days=i)
            wd = (d.isoweekday() % 7) + 1  # 1=вс
            if wd in days and d >= start:
                return d
        return None
    return None

sitemap = get("https://mypins.site/sitemap.xml")
urls = re.findall(r"<loc>([^<]+)</loc>", sitemap)
ru_event = [u for u in urls if re.search(r"mypins\.site/event/", u)]
print("sitemap url:", len(urls), "ru/en event:", len(ru_event))

snap = json.loads(get("https://mypins.site/data/events-full.json", 60))
cards = snap.get("cards") or []
print("snapshot:", snap.get("generated_at"), "cards", len(cards))
today = datetime.date(2026, 12, 5)
series = [c for c in cards if isinstance(c.get("recurrence"), dict) and c["recurrence"]]
print("series cards:", len(series))
past_series = [c for c in series if c["start_date"] < today.isoformat()]
print("series with past start_date:", len(past_series))

# индекс URL по uuid (первые 8 символов)
byid = {}
for u in ru_event:
    m = re.search(r"/event/([0-9a-f]{8})", u)
    if m:
        byid.setdefault(m.group(1), u)

sample = past_series[:int(sys.argv[1]) if len(sys.argv) > 1 else 12]
bad_past_marker, bad_jsonld, ok = 0, 0, 0
for c in sample:
    uid = c["id"].replace("-", "")[:8]
    u = byid.get(uid)
    exp = next_occ(c, today)
    if not u:
        print("  NOURL", uid, c.get("title_ru", "")[:50]); continue
    try:
        html = get(u)
    except Exception as e:
        print("  ERR", uid, e); continue
    past_mark = 'class="event-past"' in html or "event-past" in html
    sd = None
    m = re.search(r'"startDate"\s*:\s*"([0-9]{4}-[0-9]{2}-[0-9]{2})', html)
    if m:
        sd = m.group(1)
    status = []
    if past_mark: bad_past_marker += 1; status.append("PAST_MARKER")
    if sd and exp and sd[:10] < today.isoformat():
        bad_jsonld += 1; status.append("JSONLD_PAST(%s)" % sd[:10])
    if not status: ok += 1
    print(" ", uid, "exp", exp, "ld", sd, "|", ",".join(status) or "OK", "|", (c.get("title_ru") or c.get("title") or "")[:38])

print("ИТОГ: OK", ok, "PAST_MARKER", bad_past_marker, "JSONLD_PAST", bad_jsonld, "из", len(sample))
