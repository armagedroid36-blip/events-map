import { titleVillageCandidates, titleVillageAccept } from './collect-cyprus.mjs';
import fs from 'node:fs';

const d = JSON.parse(fs.readFileSync('C:/Users/armag/projects/events-map/public/data/events-full.json', 'utf8'));
const CITY = ['Лимасол','Ларнака','Никосия','Пафос','Полис','Ая-Напа','Протарас','Паралимни','Фамагуста'];
const CY_CITIES = {'Лимасол':[34.7071,33.0226],'Ларнака':[34.9182,33.6194],'Никосия':[35.1856,33.3823],
 'Пафос':[34.7782,32.4232],'Полис':[35.0375,32.4259],'Ая-Напа':[34.9889,34.0],
 'Протарас':[35.0127,34.0458],'Паралимни':[35.0395,33.9835],'Фамагуста':[35.1189,33.9436]};
const hav = (a,b,c,e)=>{const R=6371,r=x=>x*Math.PI/180;const dLat=r(c-a),dLon=r(e-b);
 const s=Math.sin(dLat/2)**2+Math.cos(r(a))*Math.cos(r(c))*Math.sin(dLon/2)**2;return 2*R*Math.asin(Math.sqrt(s));};

// карточки Кипра с адресом уровня города
const sel=[];
for(const c of d.cards){
  const b=(c.city||'').split(',')[0].trim();
  if(!CITY.includes(b)) continue;
  const addr=(c.address||'').trim();
  const core=addr.replace(/[,\s]*(Кипр|Cyprus)?\s*$/i,'').trim();
  if(core && core.toLowerCase()!==b.toLowerCase()) continue;
  sel.push({id:c.id.slice(0,8), city:b, title:c.title, cands:titleVillageCandidates(c.title)});
}
const withCand = sel.filter(s=>s.cands.length>0);
console.log(`карточек с адресом уровня города: ${sel.length}, из них с ASCII-кандидатами: ${withCand.length}`);

const UA='hermes-dot-events/1.0 (mypins.site)';
let last=0, calls=0;
async function geo(q){
  const wait=Math.max(0,1200-(Date.now()-last)); if(wait) await new Promise(r=>setTimeout(r,wait)); last=Date.now(); calls++;
  try{
    const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(),15000);
    const res=await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
      {headers:{'User-Agent':UA,Accept:'application/json','Accept-Language':'en'},signal:ctrl.signal});
    clearTimeout(t);
    if(!res.ok) return null;
    const j=await res.json(); if(!j?.[0]) return null;
    return {lat:+j[0].lat,lng:+j[0].lon,name:String(j[0].display_name||''),cls:String(j[0].class||''),type:String(j[0].type||'')};
  }catch{return null;}
}

// образец: 10 названий, где первый кандидат — не имя города
const sample = withCand.filter(s=>{
  const cityTok=s.city.toLowerCase().replace(/[^a-zа-я]/g,'');
  return s.cands.slice(0,4).some(t=>!/^(лимасол|ларнака|никосия|пафос|полис)/.test(t.toLowerCase()));
}).slice(0,10);
let accepted=0, tried=0;
for(const s of sample){
  const center=CY_CITIES[s.city];
  let got=null, used=[];
  for(const tok of s.cands.slice(0,4)){
    const g=await geo(`${tok}, Cyprus`); tried++;
    const dist=g?hav(g.lat,g.lng,center[0],center[1]):0;
    used.push(`${tok}${g?'→'+g.type:'→∅'}`);
    const ok=titleVillageAccept({geo:g,token:tok,city:s.city,distFromCityKm:dist});
    if(ok){got={tok,lat:ok.lat,lng:ok.lng,dist,name:ok.name};accepted++;break;}
  }
  console.log(`${s.id} ${s.city} «${s.title.slice(0,52)}»`);
  console.log(`   принято: ${got?`${got.tok} ${got.lat.toFixed(4)},${got.lng.toFixed(4)} ${got.dist.toFixed(1)}км | ${got.name.slice(0,80)}`:'НЕТ'} | запросов: ${used.length} [${used.join('; ')}]`);
}
console.log(`ИТОГ: образец ${sample.length}, принято ${accepted}, geocode-вызовов ${tried}, в среднем ${(tried/Math.max(1,sample.length)).toFixed(1)} на карточку`);
