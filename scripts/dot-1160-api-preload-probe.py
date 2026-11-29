import re, urllib.request, json, gzip, io

BASE = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
      "Accept-Encoding": "gzip"}

def get(url, raw=False):
    req = urllib.request.Request(url, headers=UA)
    try:
        r = urllib.request.urlopen(req, timeout=40)
        b = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            b = gzip.decompress(b)
        return r.status, (b if raw else b.decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        try:
            b = e.read()
            if e.headers.get("Content-Encoding") == "gzip":
                b = gzip.decompress(b)
            return e.code, (b if raw else b.decode("utf-8", "replace"))
        except Exception:
            return e.code, ""
    except Exception as e:
        return 0, str(e)

# --- CONTROL: broken path must 404, live page must 200
sc, _ = get(BASE + "/this-page-does-not-exist-1160/")
sl, htm = get(BASE + "/bali/")
print("CONTROL broken=%s live=%s" % (sc, sl))
assert sc == 404 and sl == 200

js = set(re.findall(r'<script[^>]+src=["\'](/assets/[^"\']+\.js)["\']', htm))
mp = set(re.findall(r'<link[^>]+rel="modulepreload"[^>]+href="(/assets/[^"\']+\.js)"', htm))
print("PAGE /bali/ scripts=%d modulepreload=%d" % (len(js), len(mp)))

# which chunks are entry (script) vs preloaded-only
entry = sorted(js)
only_mp = sorted(mp - js)
print("ENTRY:", entry)
print("PRELOAD-ONLY:", only_mp)

# fetch every preloaded-only chunk and the entry chunk; look for static imports
def chunk_body(p):
    s, b = get(BASE + p)
    return s, (b if isinstance(b, str) else "")

api = [p for p in only_mp if "/api-" in p]
print("API preload-only:", api)

for p in api:
    s, body = chunk_body(p)
    print("api chunk %s status=%s len=%d" % (p, s, len(body)))
    # who imports it statically? scan entry chunks for the file stem
    stem = p.split("/")[-1].rsplit(".", 1)[0]
    for ep in entry:
        se, eb = chunk_body(ep)
        if stem and stem in eb:
            # find import statement context
            for m in re.finditer(r'.{0,120}%s.{0,120}' % re.escape(stem), eb):
                frag = m.group(0)
                kind = "static-import" if re.search(r'from"\./%s|import"\./%s|import\{[^}]*\}from"\./%s' % ((re.escape(stem),)*3), frag) else "ref"
                print("  entry %s -> %s [%s] ...%s..." % (ep, stem, kind, frag[:140].replace("\n", " ")))
