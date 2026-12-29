import{isBillOnlyItem}from'./bill-only-items.js';

// ─── DISABLE DOUBLE-TAP ZOOM (iOS Safari) ────────────
;(()=>{let _lt=0,_lx=0,_ly=0;document.addEventListener('touchend',e=>{const t=Date.now();const tc=e.changedTouches[0];const tag=e.target.tagName.toLowerCase();const skip=tag==='button'||tag==='input'||tag==='select'||tag==='textarea'||e.target.hasAttribute('onclick')||e.target.closest('button,[onclick]');const dx=tc.clientX-_lx,dy=tc.clientY-_ly;if(!skip&&t-_lt<300&&Math.sqrt(dx*dx+dy*dy)<20)e.preventDefault();_lt=t;_lx=tc.clientX;_ly=tc.clientY;},{passive:false});})();

// ─── DATE ────────────────────────────────────────────
export function todayStr(){const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
export function pad(n){return String(n).padStart(2,'0');}
export function dateLbl(s){
  const[y,m,d]=s.split('-');
  if(s===todayStr())return'Сегодня, '+d+'.'+m;
  if(s===shiftDS(todayStr(),-1))return'Вчера, '+d+'.'+m;
  return d+'.'+m+'.'+y;
}
export function shiftDS(s,n){const d=new Date(s);d.setDate(d.getDate()+n);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}

// ─── PARSE / STATUS ──────────────────────────────────
export function parseItems(text){
  return text.split('\n').map(l=>l.trim()).filter(Boolean).map((line,i)=>{
    let qty=1,name=line;
    const m1=line.match(/^(\d+)\s*[xXхХ]\s+(.+)/);
    const m2=line.match(/^(\d+)\s+(.+)/);
    const m3=line.match(/^(.+?)\s+[xXхХ](\d+)$/);
    if(m1){qty=parseInt(m1[1]);name=m1[2].trim();}
    else if(m2){qty=parseInt(m2[1]);name=m2[2].trim();}
    else if(m3){qty=parseInt(m3[2]);name=m3[1].trim();}
    return{id:Date.now().toString(36)+'_'+i+'_'+Math.random().toString(36).slice(2,5),name,qty,status:'new'};
  });
}
export function aggStatus(items){
  if(!items||!items.length)return'new';
  items=items.filter(item=>!isBillOnlyItem(item));
  const n=items.length;
  const done=items.filter(i=>i.status==='done').length;
  const ready=items.filter(i=>i.status==='ready').length;
  const making=items.filter(i=>i.status==='making').length;
  if(done===n)return'done';
  if(done+ready===n)return'ready';
  if(making>0||ready>0||done>0)return'making';
  return'new';
}
export function normalizeOrder(o){
  if(typeof o.items==='string'){
    // Stable keys until a staff action converts the legacy text in one write.
    const status=['new','making','ready','done'].includes(o.status)?o.status:'new';
    o.items=parseItems(o.items).map((it,i)=>({...it,id:'legacy_'+i,_fbKey:'legacy_'+i,status}));
  } else if(o.items&&!Array.isArray(o.items)){
    o.items=Object.entries(o.items)
      .filter(([k,v])=>v&&typeof v==='object'&&v.name)
      .map(([k,v])=>{const it={...v};it._fbKey=k;if(!it.id)it.id=k;return it;});
  } else if(Array.isArray(o.items)){
    o.items=o.items.map((it,i)=>{
      if(!it||!it.name)return null;
      const r={...it};
      r._fbKey=String(i);
      if(!r.id)r.id=String(i);
      return r;
    }).filter(Boolean);
  }
  if(!Array.isArray(o.items))o.items=[];
  o.items.forEach(item=>{
    if(isBillOnlyItem(item))item.status='done';
    else if(!item.status)item.status='new';
  });
  o.status=aggStatus(o.items);
  return o;
}

// ─── FORMATTERS ──────────────────────────────────────
export function fmt(ts){return ts?new Date(ts).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'}):'-';}
export function fmt2(ts){return ts?new Date(ts).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'}):'-';}
export function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
export function escAttr(s){return esc(s).replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
export function empty(icon,msg){return`<div class="empty"><div class="ei">${icon}</div><p>${msg}</p></div>`;}
export function pl(n,a,b,c){return n%10===1&&n%100!==11?a:n%10>=2&&n%10<=4&&(n%100<10||n%100>=20)?b:c;}
export const DEFAULT_ADDON_PRICE=50;
export function baseItemName(name){
  return String(name||'')
    .replace(/\s+[—–-]\s+.+$/,'')
    .replace(/\s+\+\s+.+$/,'')
    .trim();
}
export function itemKey(name){return baseItemName(name).toLowerCase();}
export function itemExtraPrice(name){
  const s=String(name||'');
  let extra=0;
  const addons=s.match(/\s\+\s(.+?)(?:\s+[—–-]\s+|$)/);
  if(addons)extra+=addons[1].split(',').map(x=>x.trim()).filter(Boolean).length*DEFAULT_ADDON_PRICE;
  const option=s.match(/\s+[—–-]\s+(.+)$/);
  const price=option?.[1]?.match(/(?:\+|=|:)\s*(\d+)\s*₽?$/);
  if(price)extra+=Number(price[1])||0;
  return extra;
}

// ─── DOM HELPERS ─────────────────────────────────────
export function setBadge(id,val){
  const el=document.getElementById(id);
  if(el){el.textContent=val;el.style.display=val>0?'inline-block':'none';}
  const bn=document.getElementById('bnb-'+id);
  if(bn){bn.textContent=val;bn.classList.toggle('vis',val>0);}
  const sb=document.getElementById('sbb-'+id);
  if(sb){sb.textContent=val;sb.classList.toggle('vis',val>0);}
}
export function setEl(id,val){const el=document.getElementById(id);if(el)el.textContent=val;}

let _scrollY=0;
export function lockScroll(){
  _scrollY=window.scrollY;
  document.documentElement.style.overflow='hidden';
  document.body.style.overflow='hidden';
}
export function unlockScroll(){
  document.documentElement.style.overflow='';
  document.body.style.overflow='';
  window.scrollTo(0,_scrollY);
}

let ft={};
export function fl(id,msg){
  const el=document.getElementById(id);if(!el)return;
  el.textContent=msg;el.classList.add('show');
  clearTimeout(ft[id]);ft[id]=setTimeout(()=>el.classList.remove('show'),2800);
}
export async function safeDb(promise,errMsg='❌ Ошибка сохранения — проверь интернет'){
  try{await promise;return true;}
  catch(e){console.error('Firebase write error:',e);fl('fErr',errMsg);return false;}
}

// ─── CONFIRM MODAL ───────────────────────────────────
let _confirmResolve=null;
export function showConfirm(title,msg,okLabel='ОК'){
  return new Promise(resolve=>{
    _confirmResolve=resolve;
    const overlay=document.getElementById('confirmOverlay');
    if(!overlay){resolve(window.confirm(title+'\n'+msg));_confirmResolve=null;return;}
    document.getElementById('confirmTitle').textContent=title;
    document.getElementById('confirmMsg').textContent=msg;
    const okBtn=document.getElementById('confirmOkBtn');
    okBtn.textContent=okLabel;
    okBtn.classList.add('modal-btn-danger');
    overlay.classList.remove('hidden');
  });
}
export function confirmOk(){
  const cb=_confirmResolve;_confirmResolve=null;
  document.getElementById('confirmOverlay').classList.add('hidden');
  if(cb)cb(true);
}
export function closeConfirmModal(){
  const cb=_confirmResolve;_confirmResolve=null;
  document.getElementById('confirmOverlay').classList.add('hidden');
  if(cb)cb(false);
}
