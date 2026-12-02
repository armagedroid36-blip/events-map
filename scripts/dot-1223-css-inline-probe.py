"""Сенсор dot-1223: встроенный CSS на страницах событий — дизайн или дефект.

Проверяет распределение: активные события (есть в снимке, start_date >= сегодня)
встраивают CSS в страницу (приоритет первого экрана, seo-prerender baseWithCssLink),
прошедшие и архивные — отдают отдельным файлом /assets/*.css (кэш между страницами).

0 запросов к базе: sitemap прода + public/data/events.json.
CONTROL=1 — контроль: подставленная «активная» страница с внешним CSS должна дать провал.

Запуск: python scripts/dot-1223-css-inline-probe.py [N=24] [SEED=1223]
"""
import re, json, random, urllib.request, datetime, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
N = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 24
SEED = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 1223
CTL = os.environ.get("CONTROL") == "1"

snap = json.load(open(os.path.join(ROOT, "public", "data", "events.json"), encoding="utf-8"))
cards = snap["cards"] if isinstance(snap, dict) and "cards" in snap else snap
bypref = {c["id"][:8]: c for c in cards}
today = datetime.date.today().isoformat()

sm = urllib.request.urlopen("https://mypins.site/sitemap.xml", timeout=30).read().decode("utf-8", "replace")
urls = [u for u in re.findall(r"<loc>([^<]+)</loc>", sm) if "/event/" in u and "/en/" not in u]
random.seed(SEED)
sample = random.sample(urls, min(N, len(urls)))
HDR = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120"}

rows, errors = [], 0
def has_rec(c):
    r = c.get("recurrence")
    return isinstance(r, dict) and bool(r) and any(v for v in r.values())

def max_day(c):
    return max((c.get("start_date") or ""), (c.get("end_date") or ""))
for u in sample:
    eid = u.split("/event/")[1][:8]
    try:
        html = urllib.request.urlopen(urllib.request.Request(u, headers=HDR), timeout=25).read().decode("utf-8", "replace")
    except Exception:
        errors += 1
        continue
    inline = sum(len(m) for m in re.findall(r"<style[^>]*>([\s\S]*?)</style>", html)) > 1000
    external = any("/assets/" in l for l in re.findall(r'<link[^>]+rel="stylesheet"[^>]*>', html))
    c = bypref.get(eid)
    # контроль: первая ПРОШЕДШАЯ не-серийная страница объявляется активной -> сенсор обязан дать провал
    if c and CTL and not any(r[1] == "PAST" for r in rows) and not has_rec(c) and max_day(c) < today:
        c = dict(c, start_date="2099-01-01", end_date=None, recurrence=None)
    state = "ACTIVE" if (c and (has_rec(c) or max_day(c) >= today)) else "PAST"
    rows.append((eid, state, inline, external))

act = [r for r in rows if r[1] == "ACTIVE"]
past = [r for r in rows if r[1] == "PAST"]
bad_act = [r for r in act if not r[2]]          # активная печатается без встроенного CSS
bad_past = [r for r in past if r[2]]            # прошедшая встраивает CSS (теряет кэш)
print(f"страниц: {len(rows)} (сеть ошибок {errors}), ACTIVE {len(act)} / PAST {len(past)}")
print(f"ACTIVE со встроенным CSS: {sum(1 for r in act if r[2])}/{len(act)}; без — {len(bad_act)} {bad_act[:3]}")
print(f"PAST со встроенным CSS: {sum(1 for r in past if r[2])}/{len(past)}; с внешним /assets/: {sum(1 for r in past if r[3])}/{len(past)}")
print("ВЕРДИКТ:", "дефектов 0 (встроенный CSS — только у активных, как задумано в baseWithCssLink)" if not bad_act and not bad_past else f"дефекты: {len(bad_act)+len(bad_past)}")
if CTL:
    print("КОНТРОЛЬ:", "PASS" if bad_act else "FAIL — сенсор слеп")
