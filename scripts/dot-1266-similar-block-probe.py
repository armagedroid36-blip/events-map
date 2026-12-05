"""Зонд блока «Похожие события» на прод-страницах (0 запросов к базе).

Что проверяет: для каждой страницы события берётся ИМЕННО блок «Похожие события»
(заголовок + следующий за ним <ul>) и сверяются город (cityCrumb) и category_id
каждой ссылки с самой страницей.

Питфолы, из-за которых зонд давал ложные WRONG_CELL (05.12.2026):
  1) в альтернативу заголовка входило «Ещё события … афиша» — это ДРУГОЙ блок;
  2) после найденного заголовка брался первый <ul> вообще — на страницах с блоком
     «Другие даты серии» это его список, а не «Похожие».
Лечение: заголовок только «Похожие события|Similar events», список — СРАЗУ после
</h2>. Класс «Другие даты серии» по дизайну может содержать карточки ДРУГОЙ
категории (одна программа, разные даты) — это не дефект similarItems.

CONTROL=1 — самопроверка извлечения на синтетических страницах.
"""
import json, re, ssl, urllib.request, random, sys, os

ssl_ctx = ssl.create_default_context(); ssl_ctx.check_hostname=False; ssl_ctx.verify_mode=ssl.CERT_NONE
H={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}
def get(url, t=25):
    r=urllib.request.Request(url, headers=H)
    return urllib.request.urlopen(r, timeout=t, context=ssl_ctx).read().decode('utf-8','replace')

HEAD_RE = re.compile(r"<h2>(?:Похожие события|Similar events)</h2>\s*<ul>(.*?)</ul>", re.S)

def similar_seg(html):
    """HTML-содержимое <ul> блока «Похожие события» или '' если блока нет."""
    m = HEAD_RE.search(html)
    return m.group(1) if m else ""

def extract_ids(html):
    seg = similar_seg(html)
    return set(re.findall(r"/event/([0-9a-f]{8})", seg)) if seg else set()

# --- самопроверка извлечения -------------------------------------------------
CTL_SERIES = ('<h2>Другие даты серии</h2><ul><li><a href="/event/aaaaaaaa-x/">A</a></li></ul>'
              '<p>Ещё события в Лимасоле: афиша</p>'
              '<h2>Похожие события</h2><ul><li><a href="/event/bbbbbbbb-x/">B</a></li></ul>')
CTL_NO_BLOCK = '<p>Ещё события в Лимасоле: афиша</p><h2>Описание</h2><ul><li><a href="/event/cccccccc-x/">C</a></li></ul>'
CTL_EN = '<h2>Similar events</h2><ul><li><a href="/en/event/dddddddd-x/">D</a></li></ul>'

def control():
    ok = True
    got = extract_ids(CTL_SERIES)
    exp = {'bbbbbbbb'}
    print(("PASS" if got == exp else "FAIL"), "1) серия/«Ещё события» перед блоком ->", got, "ожидалось", exp)
    ok &= got == exp
    got = extract_ids(CTL_NO_BLOCK)
    print(("PASS" if got == set() else "FAIL"), "2) блока нет ->", got, "ожидалось set()")
    ok &= got == set()
    got = extract_ids(CTL_EN)
    print(("PASS" if got == {'dddddddd'} else "FAIL"), "3) EN-заголовок ->", got, "ожидалось {'dddddddd'}")
    ok &= got == {'dddddddd'}
    print("КОНТРОЛЬ:", "PASS" if ok else "FAIL")
    return 0 if ok else 4

if "--ctl" in sys.argv or (os.environ.get("CONTROL") == "1"):
    sys.exit(control())

# --- живой замер -------------------------------------------------------------
snap=json.loads(get("https://mypins.site/data/events-full.json"))
cards=snap.get("cards") or snap.get("events") or snap.get("items") or []
byid={}
for c in cards:
    byid[c["id"][:8]]=c
print("снимок:", snap.get("generated_at"), "карточек", len(cards))

smp=os.path.join(os.environ.get("LOCALAPPDATA","."), "Temp", "dot1266-sitemap.xml")
if os.path.exists(smp) and os.path.getsize(smp)>500000:
    xml=open(smp,encoding='utf-8').read()
else:
    xml=get("https://mypins.site/sitemap.xml", 60); open(smp,'w',encoding='utf-8').write(xml)

urls=re.findall(r"<loc>([^<]+)</loc>", xml)
ru_event=[u for u in urls if re.search(r"/event/[0-9a-f]{8}-", u)]
rnd=random.Random(int(os.environ.get("SEED","1267")))
sample=rnd.sample(ru_event, min(int(os.environ.get("SAMPLE","20")), len(ru_event)))
print(f"sitemap {len(urls)} URL, RU event {len(ru_event)}, выборка {len(sample)}")

def cpath(c):
    c=(c or '').lower()
    for k in ['убуд','ubud']: return 'ubud'
    if any(k in c for k in ['чанг','canggu','changgu']): return 'canggu'
    if any(k in c for k in ['семиньяк','seminyak']): return 'seminyak'
    if any(k in c for k in ['денпасар','denpasar']): return 'denpasar'
    if any(k in c for k in ['кута','kuta']): return 'kuta'
    if any(k in c for k in ['джимбаран','jimbaran']): return 'jimbaran'
    if any(k in c for k in ['санур','sanur']): return 'sanur'
    if any(k in c for k in ['амед','amed']): return 'amed'
    if any(k in c for k in ['табанан','tabanan']): return 'tabanan'
    if any(k in c for k in ['печату','pecatu']): return 'pecatu'
    if any(k in c for k in ['нячанг','nha trang','nha-trang']): return 'nha-trang'
    if any(k in c for k in ['дананг','da nang','da-nang']): return 'da-nang'
    if any(k in c for k in ['никосия','nicosia','lefkosia']): return 'nicosia'
    if any(k in c for k in ['лимасол','limassol','lemesos']): return 'limassol'
    if any(k in c for k in ['ларнака','larnaca','larnaka']): return 'larnaca'
    if any(k in c for k in ['пафос','paphos','pafos','peyia','pegeia','kouklia']): return 'paphos'
    if 'кипр' in c or 'cyprus' in c: return 'cyprus'
    return c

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
    seg=similar_seg(html)
    ids=set(re.findall(r"/event/([0-9a-f]{8})", seg))
    ids.discard(uid)
    total_links+=len(ids)
    if not seg:
        problems.append(("NO_BLOCK", u, mine.get("city"))); continue
    bad=[(i,c.get("city"),c.get("category_id")) for i in ids
         if (c:=byid.get(i)) and (cpath(c.get("city"))!=cpath(mine.get("city")) or c.get("category_id")!=mine.get("category_id"))]
    if bad: problems.append(("WRONG_CELL", u, f"{mine.get('city')}/{mine.get('category_id')} -> {bad[:3]}"))

print(f"страниц проверено {checked}, без блока {sum(1 for p in problems if p[0]=='NO_BLOCK')}, вне снимка (прошедшие) {len(out_of_snapshot)}, ссылок в блоках {total_links}, проблем {len(problems)}")
for p in problems[:10]: print(p)
sys.exit(4 if any(p[0]=="WRONG_CELL" for p in problems) else 0)
