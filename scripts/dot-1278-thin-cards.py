#!/usr/bin/env python3
# dot-1278: «карточки-пустышки» на витрине — живые карточки без описания И без фото.
# 0 запросов к базе: читает прод-снимок data/events-full.json.
import json, os, sys, urllib.request, datetime

URL = "https://mypins.site/data/events-full.json"
TMP = os.path.join(os.environ.get("LOCALAPPDATA", "."), "Temp", "dot1278-events-full.json")
CACHE = os.path.join(os.getcwd(), "public", "data", "events-full.json")

def load():
    try:
        req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 dot-1278"})
        raw = urllib.request.urlopen(req, timeout=40).read()
        open(TMP, "wb").write(raw)
        return json.loads(raw), "прод %s [свежий %d б]" % (URL, len(raw))
    except Exception as e:
        print("СБОЙ сети:", e)
        for p in (TMP, CACHE):
            if os.path.exists(p):
                return json.load(open(p, encoding="utf-8")), "кэш %s [УСТАРЕВШИЙ]" % p
        print("СБОЙ ЗАМЕРА: снимка нет"); sys.exit(3)

data, src = load()
cards = data.get("cards") or data.get("events") or []
print("снимок:", src)
print("cards:", len(cards), "generated_at:", data.get("generated_at") or data.get("meta", {}).get("generated_at"))

today = datetime.date.today()

def has_rule(c):
    r = c.get("recurrence")
    if isinstance(r, dict):
        return bool(r.get("freq") or r.get("days"))
    return bool(r)

def is_live(c):
    if has_rule(c):
        return True
    d = c.get("end_date") or c.get("start_date")
    if not d:
        return False
    try:
        return datetime.date.fromisoformat(str(d)[:10]) >= today
    except Exception:
        return False

live = [c for c in cards if is_live(c)]
def text(c):
    for k in ("description", "description_ru", "d_ru"):
        v = c.get(k)
        if isinstance(v, str) and len(v.strip()) >= 40:
            return v.strip()
    return ""

def photos(c):
    p = c.get("photos") or []
    return [x for x in p if isinstance(x, str) and x.startswith("http")]

no_desc = [c for c in live if not text(c)]
no_photo = [c for c in live if not photos(c)]
thin = [c for c in live if not text(c) and not photos(c)]
print("живых:", len(live))
print("без описания:", len(no_desc), "без фото:", len(no_photo), "БЕЗ ОБОИХ (пустышка):", len(thin))

from collections import Counter
byc = Counter((c.get("city") or "?").split(",")[0] for c in thin)
print("пустышки по городам:", byc.most_common())
for c in thin[:12]:
    print("  ", str(c.get("id"))[:8], "|", (c.get("title_ru") or c.get("title") or "")[:60], "|", c.get("city"), "|", c.get("start_date"))

# контроль: подмешиваем синтетическую пустышку
ctl = len(thin)
fake = {"id": "ctl-0000", "title": "КОНТРОЛЬ пустышка", "city": "Тест", "start_date": str(today + datetime.timedelta(days=1))}
thin2 = [c for c in live + [fake] if (not text(c) and not photos(c))]
print("КОНТРОЛЬ:", "PASS" if len(thin2) == ctl + 1 else "FAIL", "(было %d, с подмешанной %d)" % (ctl, len(thin2)))
