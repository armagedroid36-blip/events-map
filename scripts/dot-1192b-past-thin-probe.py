"""dot-1192b: не пустышки ли ПРОШЕДШИЕ страницы событий (текст + внутренние ссылки + маркер «прошло»)."""
import json, re, urllib.request, gzip, random

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
SITEMAP = "https://mypins.site/sitemap.xml"
EV = re.compile(r"https://mypins\.site/event/([0-9a-f]{8})[0-9a-f-]{28}/([a-z0-9-]+)/$")


def get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            d = gzip.decompress(d)
        return d.decode("utf-8", "ignore")


xml = get(SITEMAP)
urls = [u for u in re.findall(r"<loc>([^<]+)</loc>", xml) if EV.search(u)]
snap = json.load(open("public/data/events.json", encoding="utf-8"))["cards"]
today = "2026-12-01"
last = lambda r: (r.get("end_date") or r.get("start_date") or "")[:10]
byid = {r["id"][:8]: r for r in snap}
past = [u for u in urls if (u.split("/")[4][:8] in byid and last(byid[u.split("/")[4][:8]]) < today
                            and not byid[u.split("/")[4][:8]].get("recurrence"))]
alias = [u for u in urls if u.split("/")[4][:8] not in byid]
random.seed(1192)
print("past live", len(past), "not-in-snapshot", len(alias))
for label, sample in (("PAST", random.sample(past, min(8, len(past)))),
                      ("ARCH", random.sample(alias, min(8, len(alias))))):
    rows = []
    for u in sample:
        try:
            html = get(u)
        except Exception as e:
            rows.append((u[:60], "ERR " + str(e)[:30])); continue
        body = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html)
        text = re.sub(r"<[^>]+>", " ", body)
        words = len(re.findall(r"\w{3,}", text))
        links = len(set(re.findall(r'/event/[0-9a-f]{8}[0-9a-f-]{28}/', html)))
        ended = "прошло" in html.lower() or "Событие прошло" in html
        canon = re.search(r'rel="canonical"[^>]*href="([^"]+)"', html)
        canon = canon.group(1) if canon else ""
        rows.append((words, links, ended, canon.rstrip("/") == u.rstrip("/"), u[:70]))
    print(label, "words/links/маркер/self-canon:")
    for r in rows:
        print(" ", r)
