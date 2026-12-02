import re, random, subprocess, json, sys

BASE = "https://mypins.site"

def get(url):
    p = subprocess.run(["curl","-s","-L","--max-time","40","-A",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36", url],
        capture_output=True)
    return p.stdout.decode("utf-8","ignore")

def facts(html):
    ogs = re.findall(r'<meta[^>]+property="og:image"[^>]+content="([^"]+)"', html)
    imgs = re.findall(r'<img[^>]+src="([^"]+)"', html)
    ld = re.findall(r'"image"\s*:\s*"([^"]+)"', html)
    return ogs, imgs, ld

def is_ph(u):
    s = u.lower()
    tok = ["og-default","placeholder","no-image","noimage","default","dummy","blank","stub","logo","sprite"]
    path = re.sub(r'^https?://[^/]+','', s)
    return any(t in path for t in tok)

# 1) карточка 3f3976ff
url1 = BASE + "/event/3f3976ff-a893-41ff-bda7-930d6a7bdefc/pokaz-filma/"
h = get(url1)
og, im, ld = facts(h)
print("CARD 3f3976ff status_len", len(h))
print(" og:", og)
print(" img:", im)
print(" ld_image:", ld)
print(" has_ogdefault:", "og-default" in h)

# 2) выборка страниц: sitemap RU event
sm = get(BASE + "/sitemap.xml")
urls = re.findall(r'<loc>(https://mypins\.site/event/[^<]+)</loc>', sm)
print("SITEMAP ru-event", len(urls))
random.seed(1213)
sample = random.sample(urls, 40) if len(urls) > 40 else urls
tot_img = tot_ph_img = tot_ph_og = with_photo = 0
bad = []
for u in sample:
    hh = get(u)
    if len(hh) < 2000:
        continue
    og, im, ld = facts(hh)
    if im: with_photo += 1
    tot_img += len(im)
    phs = [x for x in im+og+ld if is_ph(x)]
    tot_ph_img += len([x for x in im if is_ph(x)])
    tot_ph_og += len([x for x in og+ld if is_ph(x)])
    if phs: bad.append((u, phs[:3]))
print("SAMPLE", len(sample), "pages_with_img", with_photo, "img_total", tot_img)
print("placeholder_in_img", tot_ph_img, "placeholder_in_og_or_ld", tot_ph_og)
for b in bad: print(" BAD", b)
