#!/usr/bin/env python3
# dot-1203: запас свежести витрины по замороженному снимку (0 запросов к базе).
# Печатает живых не-серийных по городам, горизонт Вьетнама/Бали и «живых на дату» 0/7/14/30/60/90 дней.
import json, collections, datetime as dt
d=json.load(open('public/data/events.json',encoding='utf-8'))['cards']
today=dt.date(2026,12,1)
def last(c):
    for k in ('end_date','start_date'):
        v=c.get(k)
        if v: return dt.date.fromisoformat(v[:10])
def hasrec(c):
    r=c.get('recurrence'); return isinstance(r,dict) and bool(r) and r.get('freq') not in (None,'none')
vn=[c for c in d if (c.get('city') or '').lower().startswith(('нячанг','дананг','nha','da nang','да-нанг'))]
vn_live=[c for c in vn if (last(c) or today)>=today]
print('VN cards',len(vn),'live',len(vn_live),'series',sum(1 for c in vn if hasrec(c)))
for c in sorted(vn_live,key=lambda x:(last(x) or today))[-6:]:
    print(' ',last(c), c.get('city'), (c.get('title') or '')[:45], 'series' if hasrec(c) else '')
bali=[c for c in d if 'bali' in (c.get('city') or '').lower() or 'бали' in (c.get('city') or '').lower()]
print('Bali cards',len(bali),'live',sum(1 for c in bali if (last(c) or today)>=today),'series',sum(1 for c in bali if hasrec(c)))
# cumulative live non-series by date
liv=[c for c in d if not hasrec(c) and (last(c) or today)>=today]
cnt=collections.Counter(last(c) for c in liv)
cum=len(liv)
pts={}
for off in (0,7,14,21,30,45,60,90):
    day=today+dt.timedelta(days=off)
    # live on that day = events with last>=day
    pts[off]=sum(1 for c in liv if last(c)>=day)
print('живых не-серийных на дату: ', pts)
