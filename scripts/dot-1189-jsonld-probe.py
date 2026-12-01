import re, json, urllib.request, gzip, random, sys

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    r = urllib.request.urlopen(req, timeout=timeout); d = r.read()
    if r.headers.get("Content-Encoding") == "gzip": d = gzip.decompress(d)
    return r.status, d.decode("utf-8", "ignore")

LD_RE = re.compile(r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.S | re.I)

def jsonld_blocks(h):
    out = []
    for m in LD_RE.finditer(h):
        raw = m.group(1).strip()
        try:
            out.append(json.loads(raw))
        except Exception as e:
            out.append({"__parse_error__": str(e)[:80]})
    return out

def walk_events(node, acc):
    if isinstance(node, list):
        for x in node: walk_events(x, acc)
    elif isinstance(node, dict):
        t = node.get("@type")
        ts = t if isinstance(t, list) else [t]
        if any(x == "Event" for x in ts): acc.append(node)
        for k in ("@graph", "itemListElement", "item", "mainEntity"):
            if k in node: walk_events(node[k], acc)
    return acc

def check_ev(ev):
    probs = []
    if not ev.get("name"): probs.append("no-name")
    sd = ev.get("startDate")
    if not sd: probs.append("no-startDate")
    elif not re.match(r'^\d{4}-\d{2}-\d{2}', str(sd)): probs.append("bad-startDate")
    ed = ev.get("endDate")
    if ed:
        if not re.match(r'^\d{4}-\d{2}-\d{2}', str(ed)): probs.append("bad-endDate")
        elif sd and str(ed)[:10] < str(sd)[:10]: probs.append("end<start")
    loc = ev.get("location")
    if not loc: probs.append("no-location")
    else:
        locs = loc if isinstance(loc, list) else [loc]
        for l in locs:
            if not isinstance(l, dict): probs.append("location-not-object"); continue
            if not l.get("name"): probs.append("loc-no-name")
            ad = l.get("address")
            if not ad: probs.append("loc-no-address")
            elif isinstance(ad, dict):
                if not (ad.get("addressLocality") or ad.get("streetAddress")): probs.append("addr-empty")
            elif not str(ad).strip(): probs.append("addr-empty")
    offers = ev.get("offers")
    if offers:
        offs = offers if isinstance(offers, list) else [offers]
        for o in offs:
            if not isinstance(o, dict): probs.append("offer-not-object"); continue
            if "price" in o and not o.get("priceCurrency"): probs.append("price-without-currency")
            if "priceCurrency" in o and "price" not in o: probs.append("currency-without-price")
    # iso date parse
    for key in ("startDate", "endDate"):
        v = ev.get(key)
        if v and not re.match(r'^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?$', str(v)):
            probs.append("unparsable-" + key)
    return sorted(set(probs))

# --- контроль сенсора ---
CTL = [
 ({"@type":"Event","name":"X","startDate":"2026-12-01T18:00:00+02:00",
   "location":{"name":"Hall","address":{"streetAddress":"A 1","addressLocality":"Limassol"}}}, []),
 ({"@type":"Event","startDate":"2026-12-01","location":{"name":"H","address":"Cyprus"}}, ["no-name"]),
 ({"@type":"Event","name":"X","startDate":"01.12.2026","location":{"name":"H","address":"C"}}, ["bad-startDate","unparsable-startDate"]),
 ({"@type":"Event","name":"X","startDate":"2026-12-02","endDate":"2026-12-01","location":{"name":"H","address":"C"}}, ["end<start"]),
 ({"@type":"Event","name":"X","startDate":"2026-12-01","location":{"name":"H","address":{"addressLocality":"Limassol"}},"offers":{"price":20,"priceCurrency":"USD"}}, []),
 ({"@type":"Event","name":"X","startDate":"2026-12-01","location":{"name":"H","address":"C"},"offers":{"price":20}}, ["price-without-currency"]),
 ({"@type":"Event","name":"X","startDate":"2026-12-01"}, ["no-location"]),
]
ok = 0
for ev, exp in CTL:
    got = check_ev(ev)
    if got == exp: ok += 1
    else: print("CTL FAIL exp", exp, "got", got)
print(f"CONTROL {ok}/{len(CTL)}", "PASS" if ok==len(CTL) else "FAIL")

# --- выборка ---
s, sm = get("https://mypins.site/sitemap.xml")
urls = [u for u in re.findall(r'<loc>(.*?)</loc>', sm) if "/event/" in u]
print("event urls", len(urls))
random.seed(1189)
sample = random.sample(urls, 60)
bad = 0; no_ld = 0; parse_err = 0; probs_count = {}; noindex = 0; skip_ended = 0; no_event_active = 0; with_ev = 0
for u in sample:
    try:
        st, h = get(u)
    except Exception as e:
        bad += 1; print("ERR", u, e); continue
    if re.search(r'<meta[^>]+name=["\']robots["\'][^>]+noindex', h, re.I): noindex += 1
    blocks = jsonld_blocks(h)
    if not blocks: no_ld += 1; print("NO JSONLD", u); continue
    evs = []
    for b in blocks:
        if "__parse_error__" in b: parse_err += 1; print("PARSE", u, b["__parse_error__"]); continue
        walk_events(b, evs)
    uniq = {json.dumps(e, sort_keys=True) for e in evs}
    if evs: with_ev += 1
    if not evs:
        ended = bool(re.search(r'Event has ended|Событие прошло|прошло', h, re.I))
        if ended:
            skip_ended += 1
        else:
            no_event_active += 1
            print("NO EVENT (ACTIVE!)", u)
    for e in uniq:
        for p in check_ev(json.loads(e)):
            probs_count[p] = probs_count.get(p, 0) + 1
            if p not in ("no-name",): print("PROB", p, u)
print(f"checked {len(sample)}: with_event {with_ev}, skip_ended(без Event у прошедших) {skip_ended}, NO_EVENT_ACTIVE {no_event_active}, errors {bad}, no_jsonld {no_ld}, parse_errors {parse_err}, noindex {noindex}")
print("problem counts:", probs_count)
