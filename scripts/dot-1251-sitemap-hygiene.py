#!/usr/bin/env python3
"""dot-1251: гигиена sitemap прода — дубли loc, хост, lastmod (наличие/ISO/будущее), пустые/битые элементы.
0 запросов к базе. CONTROL=1 подмешивает заведомо битые записи.
"""
import re, sys, urllib.request, urllib.error, datetime, collections

URL = "https://mypins.site/sitemap.xml"
CTL = "--ctl" in sys.argv or "CONTROL=1" in sys.argv

def fetch(u):
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0 hermes-dot/1.0"})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode("utf-8", "replace")

def parse(xml):
    out = []
    for m in re.finditer(r"<url>(.*?)</url>", xml, re.S):
        blk = m.group(1)
        loc = re.search(r"<loc>\s*(.*?)\s*</loc>", blk, re.S)
        lm = re.search(r"<lastmod>\s*(.*?)\s*</lastmod>", blk, re.S)
        out.append((loc.group(1) if loc else None, lm.group(1) if lm else None))
    return out

def main():
    xml = fetch(URL)
    rows = parse(xml)
    if CTL:
        rows += [("https://mypins.site/ctl-dup/", "2026-12-03"),
                 ("https://mypins.site/ctl-dup/", "2026-12-03"),
                 ("https://evil.example.com/x/", None),
                 ("https://mypins.site/ctl-bad-lastmod/", "not-a-date"),
                 ("https://mypins.site/ctl-future/", "2030-01-01")]
    now = datetime.datetime.now(datetime.timezone.utc).date()
    locs = [r[0] for r in rows]
    dups = {k: v for k, v in collections.Counter(locs).items() if v > 1}
    no_loc = sum(1 for l in locs if not l)
    bad_host = [l for l in locs if l and not l.startswith("https://mypins.site/")]
    no_lm = [l for l, lm in rows if l and not lm]
    bad_lm, future_lm, ok_lm = [], [], 0
    lam = {}
    for l, lm in rows:
        if not l or not lm:
            continue
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(T[\d:.]+Z?([+-]\d{2}:\d{2})?)?", lm.strip()):
            bad_lm.append((l, lm)); continue
        try:
            d = datetime.date.fromisoformat(lm.strip()[:10])
        except ValueError:
            bad_lm.append((l, lm)); continue
        if d > now + datetime.timedelta(days=1):
            future_lm.append((l, lm))
        else:
            ok_lm += 1
            lam[d.isoformat()] = lam.get(d.isoformat(), 0) + 1
    print(f"URL всего: {len(rows)}  уникальных loc: {len(set(locs))}")
    print(f"дублей loc: {len(dups)}  без loc: {no_loc}  чужой хост: {len(bad_host)}")
    print(f"без lastmod: {len(no_lm)}  битый lastmod: {len(bad_lm)}  lastmod в будущем: {len(future_lm)}  валидных: {ok_lm}")
    top = sorted(lam.items())[-5:]
    print("свежие lastmod:", top)
    for name, lst in (("DUP", list(dups)[:3]), ("BAD_HOST", bad_host[:3]), ("BAD_LM", bad_lm[:3]), ("FUT", future_lm[:3])):
        if lst:
            print(f"  {name}: {lst}")
    bad = len(dups) + no_loc + len(bad_host) + len(bad_lm) + len(future_lm)
    print(f"ИТОГ: дефектов {bad}")
    if CTL:
        exp = 4  # dup(1), чужой хост(1), битый lastmod(1), будущее(1)
        print(f"КОНТРОЛЬ: {'PASS' if bad == exp and len(dups)==1 else 'FAIL'} (ожидалось {exp})")
    sys.exit(4 if bad else 0)

if __name__ == "__main__":
    main()
