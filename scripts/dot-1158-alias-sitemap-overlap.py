import json, re, os
d = os.path.dirname(os.path.abspath(__file__))
al = json.load(open(os.path.join(d, "alias.json"), encoding="utf-8"))
sm = open(os.path.join(d, "sm.xml"), encoding="utf-8", errors="ignore").read()
locs = re.findall(r"<loc>([^<]+)</loc>", sm)
host = "https://mypins.site/"
paths = [u[len(host):] if u.startswith(host) else u for u in locs]
smset = set(p.rstrip("/") for p in paths)
alias = set(a.rstrip("/") for a in al)
print("sitemap urls:", len(locs), "unique:", len(smset))
print("alias entries:", len(al), "unique:", len(alias))
print("DUPES in sitemap:", len(paths) - len(smset))
inter = sorted(alias & smset)
print("ALIAS IN SITEMAP:", len(inter))
for x in inter[:15]:
    print("  ", x)
# alias pages that are events
ev_alias = [a for a in alias if "/event/" in a]
print("alias/event:", len(ev_alias), " alias/landing:", len(alias) - len(ev_alias))
# also: what share of sitemap urls are in alias? -> if sitemap includes alias urls, they are duplicates of canonical
# check a sample of non-alias event urls' presence count
print("sample sitemap event urls:", [p for p in paths if "/event/" in p][:3])
