import json, re, ssl, urllib.request, random, sys, os

ssl_ctx = ssl.create_default_context(); ssl_ctx.check_hostname=False; ssl_ctx.verify_mode=ssl.CERT_NONE
H={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}
def get(url, t=25):
    r=urllib.request.Request(url, headers=H)
    return urllib.request.urlopen(r, timeout=t, context=ssl_ctx).read().decode('utf-8','replace')

snap=json.loads(get("https://mypins.site/data/events-full.json"))
cards=snap.get("cards") or snap.get("events") or snap.get("items") or []
byid={}
for c in cards:
    byid[c["id"][:8]]=c
print("снимок:", snap.get("generated_at"), "карточек", len(cards))

smp="%LOCALAPPDATA%/Temp/dot1266-sitemap.xml".replace("%LOCALAPPDATA%", os.environ["LOCALAPPDATA"])
if os.path.exists(smp) and os.path.getsize(smp)>500000:
    xml=open(smp,encoding='utf-8').read()
else:
    xml=get("https://mypins.site/sitemap.xml", 60); open(smp,'w',encoding='utf-8').write(xml)
locs=re.findall(r"<loc>([^<]+)</loc>", xml)
ru=[u for u in locs if re.search(r"/event/[0-9a-f]{8}", u) and "/en/" not in u]
random.seed(1266)
sample=random.sample(ru, 20)
print("sitemap:", len(locs), "RU event:", len(ru), "выборка", len(sample))

def cpath(city):
    c=(city or '').lower()
    if not c: return None
    if 'нячанг' in c or 'nha trang' in c: return 'nha-trang'
    if 'дананг' in c or 'da nang' in c or 'danang' in c: return 'da-nang'
    if any(k in c for k in ['бали','bali','ubud','убуд','canggu','чангу','seminyak','семиньяк','kuta','кута','denpasar','gianyar']): return 'bali'
    if any(k in c for k in ['никосия','nicosia','lefkosia','lefkosa','strovolos','latsia']): return 'nicosia'
    if any(k in c for k in ['лимасол','limassol','lemesos','lemessos']): return 'limassol'
    if any(k in c for k in ['ларнака','larnaca','larnaka']): return 'larnaca'
    if any(k in c for k in ['пафос','paphos','pafos','peyia','pegeia','kouklia']): return 'paphos'
    if 'кипр' in c or 'cyprus' in c: return 'cyprus'
    return c

def strip_blocks(html):
    # блок похожих событий: ищем заголовок и берём следующий <ul>...</ul>/<div>
    m=re.search(r"(Похожие события|Similar events|Ещё события|More events)", html)
    return m.start() if m else -1

problems=[]; total_links=0; checked=0; out_of_snapshot=[]
for u in sample:
    try: html=get(u)
    except Exception as e:
        problems.append(("NET", u, str(e)[:40])); continue
    checked+=1
    uid=re.search(r"/event/([0-9a-f]{8})", u).group(1)
    mine=byid.get(uid)
    if not mine:
        out_of_snapshot.append(u); continue
    mycity=(mine or {}).get("city","")
    pos=strip_blocks(html)
    seg=""
    if pos>=0:
        ul=html.find("<ul", pos); end=html.find("</ul>", ul) if ul>=0 else -1
        seg=html[ul:end+5] if ul>=0 and end>ul else ""
    ids=set(re.findall(r"/event/([0-9a-f]{8})", seg)) if seg else set()
    ids.discard(uid)
    total_links+=len(ids)
    bad=[]
    for i in ids:
        c=byid.get(i)
        if not c: continue  # вне снимка (прошедшие)
        if c.get("city")!=mycity:
            bad.append((i, c.get("city")))
    if pos<0:
        problems.append(("NO_BLOCK", u, mycity))
    else:
        bad=[(i,c.get("city"),c.get("category_id")) for i in ids if (c:=byid.get(i)) and (cpath(c.get("city"))!=cpath(mycity) or c.get("category_id")!=mine.get("category_id"))]
        if bad: problems.append(("WRONG_CELL", u, f"{mycity}/{mine.get('category_id')} -> {bad[:3]}"))

print(f"страниц проверено {checked}, вне снимка (прошедшие) {len(out_of_snapshot)}, ссылок в блоках {total_links}, проблем {len(problems)}")
for p in problems[:10]: print(p)
if "--ctl" in sys.argv:
    print("КОНТРОЛЬ: страницы существуют, блок найден у", sum(1 for _ in range(0)) or "n/a")
