import{visitPricePending}from'./bill-prices.js';
import{S}from'./state.js';
import{db,ref,update,fbUpdate,push,runTransaction}from'./firebase.js';
import{todayStr,dateLbl,shiftDS,fmt,fmt2,esc,escAttr,pl,fl,showConfirm,lockScroll,unlockScroll,itemKey,itemExtraPrice}from'./utils.js';
import{BUILTIN_MENU}from'./menu-data.js';
import{nextOrderNum}from'./counters.js';
import{applyStockDeltas}from'./stock.js';
import{permanentQrTokens,qrUrl,printQrCards}from'./qr.js';

// ─── DATE NAV STATE ──────────────────────────────────
let _datesExpanded=false;
let _closedDatesExpanded=false;
let _quickCorkageOpen=false;
export function toggleDatesExpanded(){_datesExpanded=!_datesExpanded;renderTables();}
export function toggleClosedDatesExpanded(){_closedDatesExpanded=!_closedDatesExpanded;renderClosed();}
export function toggleQuickCorkage(){_quickCorkageOpen=!_quickCorkageOpen;renderTables();}

// ─── TABLE META ───────────────────────────────────────
export function tKey(date,tNum){return date+'_'+tNum;}
export function genToken(){return Math.random().toString(36).slice(2,10)+Math.random().toString(36).slice(2,6);}
export function getTMeta(date,tNum){
  const k=tKey(date,tNum);
  if(!S.tablesMeta[k])S.tablesMeta[k]={status:'open',openedAt:Date.now(),date,tNum,token:genToken()};
  if(!S.tablesMeta[k].token)S.tablesMeta[k].token=genToken();
  return S.tablesMeta[k];
}

export function shortItemName(name){
  const m=name.match(/^Пробковый сбор — (.+)$/);
  if(!m)return name;
  const lbl=m[1].replace('Пиво / Лимонады / Напитки','Пиво/Лимонады').replace('Вино / Шампанское','Вино').replace('Крепкий алкоголь','Крепкий');
  return'🍾 Пробка · '+lbl;
}

export function getItemPrice(name){
  const menu=S.BUILTIN_MENU_LIVE.length?S.BUILTIN_MENU_LIVE:BUILTIN_MENU;
  const key=itemKey(name);
  for(const cat of menu){
    for(const item of(cat.items||[])){
      if(itemKey(item.name)===key)return(item.price||0)+itemExtraPrice(name);
    }
  }
  return 0;
}

// ─── TABLE ACTIONS ────────────────────────────────────
export function summarizeTableItems(items){
  const groups=new Map();
  for(const item of items){
    const unitPrice=Number(item.price??getItemPrice(item.name));
    const key=JSON.stringify([item.menuItemId??item.productId??'',item.name.trim().toLowerCase(),unitPrice]);
    const row=groups.get(key)||{name:item.name,qty:0,kopecks:0};
    const qty=Number(item.qty);
    row.qty+=qty;
    row.kopecks+=Math.round(unitPrice*100)*qty;
    groups.set(key,row);
  }
  return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
const TABLE_OPEN_LIMIT=12*60*60*1000;
const autoClosing=new Set();
// Free Spark: staff clients check expiry; the transaction arbitrates concurrent clients.
export async function autoCloseExpiredTables(now=Date.now()){
  if(!S.role)return;
  await Promise.all(Object.entries(S.tablesMeta).map(async([key,meta])=>{
    const openedAt=Number(meta.openedAt),sid=meta.sid||'default';
    if(meta.status!=='open'||!Number.isFinite(openedAt)||openedAt<=0||now-openedAt<TABLE_OPEN_LIMIT||autoClosing.has(key))return;
    autoClosing.add(key);
    try{
      const saved=await runTransaction(ref(db,'tables/'+key),current=>{
        // A reopened/replaced session must never be closed by an older client's check.
        if(!current||current.status!=='open'||(current.sid||'default')!==sid||Number(current.openedAt)!==openedAt)return;
        const sessions=(current.closedSessions||[]).filter(s=>s.sid!==sid);
        sessions.push({sid,openedAt,closedAt:now,autoClosed:true});
        return{...current,status:'closed',closedAt:now,autoClosed:true,closedSessions:sessions};
      },{applyLocally:false});
      if(saved.committed){S.tablesMeta[key]=saved.snapshot.val();window.renderAll?.();}
    }catch(e){console.error('autoCloseExpiredTables',key,e);}
    finally{autoClosing.delete(key);}
  }));
}

export async function closeTable(date,tNum,sid){
  const k=tKey(date,tNum),expected=S.tablesMeta[k];
  const sessionId=sid||expected?.sid||'default',openedAt=expected?.openedAt;
  const ok=await showConfirm(`💳 Закрыть стол ${tNum}?`,'Отметить как оплачен.','ЗАКРЫТЬ / ОПЛАЧЕН');
  if(!ok)return;
  if(visitPricePending(date,tNum,sessionId)){fl('fInfo','Идёт пересчёт цен. Повторите закрытие после обновления суммы.');return;}
  const closedAt=Date.now();
  try{
    const saved=await runTransaction(ref(db,'tables/'+k),current=>{
      if(!current||(current.sid||'default')!==sessionId||current.openedAt!==openedAt)return;
      const m=current,sessions=[...(m.closedSessions||[])];
      if(m.status==='closed'&&sessions.some(s=>s.sid===sessionId))return m;
      sessions.push({sid:sessionId,closedAt,openedAt:m.openedAt});
      const next={...m,status:'closed',closedAt,closedSessions:sessions};
      delete next.autoClosed;
      return next;
    },{applyLocally:false});
    if(!saved.committed){fl('fInfo','Посещение изменилось. Откройте актуальный счёт стола.');return;}
    S.tablesMeta[k]=saved.snapshot.val();
    renderTables();renderClosed();fl('fOk','✅ Стол '+tNum+' закрыт');
  }catch(e){
    console.error('closeTable',e);
    renderTables();renderClosed();fl('fErr','❌ Не удалось закрыть стол. Проверьте соединение и повторите.');
  }
}

export async function reopenTable(date,tNum){
  const key=tKey(date,tNum),token=genToken(),openedAt=Date.now();
  try{
    const saved=await runTransaction(ref(db,'tables/'+key),current=>{
      if(!current)return;
      const sid=current.sid||'default';
      const next={...current,status:'open',openedAt,token,closedSessions:(current.closedSessions||[]).filter(s=>s.sid!==sid)};
      delete next.closedAt;delete next.autoClosed;
      return next;
    },{applyLocally:false});
    if(!saved.committed)throw new Error('Table reopen was not committed');
    S.tablesMeta[key]=saved.snapshot.val();
    renderTables();renderClosed();fl('fOk','↩ Стол '+tNum+' переоткрыт — постоянный QR тот же');
  }catch(e){console.error('reopenTable',e);fl('fErr','❌ Не удалось переоткрыть стол. Проверьте соединение и повторите.');}
}

let _renameCb=null;
function openRenameModal(currentName,cb){
  const overlay=document.getElementById('renameOverlay');
  if(overlay){
    _renameCb=cb;
    document.getElementById('renameSub').textContent='Сейчас: '+currentName;
    const inp=document.getElementById('renameInput');
    inp.value='';overlay.classList.remove('hidden');
    setTimeout(()=>inp.focus(),100);return;
  }
  const val=(window.prompt('Новое название стола (сейчас: '+currentName+')','')||'').trim().toUpperCase();
  if(val&&val!==String(currentName))cb(val);
}
export function closeRenameModal(){
  const overlay=document.getElementById('renameOverlay');
  if(overlay)overlay.classList.add('hidden');
  _renameCb=null;
}
export function confirmRename(){
  const val=document.getElementById('renameInput').value.trim().toUpperCase();
  if(!val){fl('fInfo','Введите название!');return;}
  const cb=_renameCb;_renameCb=null;
  const overlay=document.getElementById('renameOverlay');
  if(overlay)overlay.classList.add('hidden');
  if(cb)cb(val);
}
export async function renameTable(date,oldTNum,sid){
  const overlay=document.getElementById('renameOverlay');
  if(overlay){openRenameModal(oldTNum,async(newTNum)=>{await doRenameTable(date,oldTNum,sid,newTNum);});}
  else{const val=(window.prompt('Новое название стола (сейчас: '+oldTNum+'):',oldTNum)||'').trim().toUpperCase();if(val&&val!==String(oldTNum))await doRenameTable(date,oldTNum,sid,val);}
}
export async function doRenameTable(date,oldTNum,sid,newTNum){
  if(!newTNum||newTNum===String(oldTNum))return;
  const upd={};
  S.orders.forEach(o=>{
    const oSid=o.sid||'default';
    if(o.date===date&&String(o.table)===String(oldTNum)&&oSid===sid){upd[`orders/${o.id}/table`]=newTNum;o.table=newTNum;}
  });
  const oldKey=tKey(date,oldTNum),newKey=tKey(date,newTNum);
  if(S.tablesMeta[oldKey]){
    S.tablesMeta[newKey]={...S.tablesMeta[oldKey],tNum:newTNum};
    delete S.tablesMeta[oldKey];
    upd[`tables/${oldKey}`]=null;upd[`tables/${newKey}`]=S.tablesMeta[newKey];
  }
  await update(ref(db),upd);
  renderTables();renderClosed();fl('fOk',`✅ Стол ${oldTNum} → ${newTNum}`);
}
export async function deleteTable(date,tNum,sid){
  const tOrders=S.orders.filter(o=>o.date===date&&String(o.table)===String(tNum)&&(o.sid||'default')===sid);
  const ok=await showConfirm(`🗑 Удалить стол ${tNum}?`,`Будет удалено ${tOrders.length} ${pl(tOrders.length,'заказ','заказа','заказов')}.`);
  if(!ok)return;
  const stockDeltas=[];
  tOrders.forEach(o=>(o.items||[]).forEach(it=>stockDeltas.push({name:it.name,delta:-it.qty})));
  if(stockDeltas.length)await applyStockDeltas(stockDeltas);
  const upd={};
  tOrders.forEach(o=>{upd[`orders/${o.id}`]=null;});
  const k=tKey(date,tNum);upd[`tables/${k}`]=null;delete S.tablesMeta[k];
  await update(ref(db),upd);
  S.orders=S.orders.filter(o=>!(o.date===date&&String(o.table)===String(tNum)&&(o.sid||'default')===sid));
  renderTables();renderClosed();
  if(window.renderAll)window.renderAll();
  fl('fOk',`🗑 Стол ${tNum} удалён`);
}

export async function logTable(date,tNum){
  const m=getTMeta(date,tNum);m.loggedAt=Date.now();
  await fbUpdate('tables',S.tablesMeta);
  renderTables();fl('fOk','📋 Стол '+tNum+' — внесено в систему в '+fmt2(m.loggedAt));
}
export async function unlogTable(date,tNum){
  const m=getTMeta(date,tNum);delete m.loggedAt;m.loggedAt=null;
  await fbUpdate('tables',S.tablesMeta);
  renderTables();fl('fInfo','↩ Отметка "вбили в систему" снята');
}

document.addEventListener('click',event=>{
  const button=event.target.closest('[data-bill-toggle]');
  if(!button)return;
  const open=button.getAttribute('aria-expanded')!=='true';
  button.setAttribute('aria-expanded',String(open));
  document.getElementById(button.getAttribute('aria-controls'))?.classList.toggle('open',open);
  button.querySelector('.tb-chev')?.classList.toggle('open',open);
});

// ─── QR CODE ─────────────────────────────────────────
export async function showQR(tNum){
  let tokens;
  try{tokens=await permanentQrTokens([tNum]);}
  catch(e){console.error('show QR',e);fl('fErr','Не удалось получить постоянный QR. Проверьте связь и повторите.');return;}
  const guestUrl=qrUrl(tNum,tokens[String(tNum)]);
  document.getElementById('qrTableNum').textContent=tNum;
  document.getElementById('qrUrlText').textContent=guestUrl;
  const canvas=document.getElementById('qrCanvas');
  const ctx=canvas.getContext('2d');ctx.clearRect(0,0,220,220);
  try{
    const qr=window.qrcode(0,'M');qr.addData(guestUrl);qr.make();
    const size=220,cells=qr.getModuleCount();
    const cellSize=Math.floor((size-16)/cells);const offset=Math.floor((size-cells*cellSize)/2);
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,size,size);ctx.fillStyle='#1a1825';
    for(let r=0;r<cells;r++)for(let c=0;c<cells;c++)if(qr.isDark(r,c))ctx.fillRect(offset+c*cellSize,offset+r*cellSize,cellSize,cellSize);
  }catch(e){ctx.fillStyle='#fff';ctx.fillRect(0,0,220,220);ctx.fillStyle='#333';ctx.font='11px monospace';ctx.textAlign='center';ctx.fillText('QR недоступен',110,110);}
  document.getElementById('qrOverlay').classList.remove('hidden');
  lockScroll();
}
export function closeQrModal(){document.getElementById('qrOverlay').classList.add('hidden');unlockScroll();}
export async function printTableQr(){
  const table=document.getElementById('qrTableNum').textContent;
  const input=document.getElementById('qrPrintCopies');
  if(!input.checkValidity()){input.reportValidity();return;}
  const copies=Number(input.value);
  const win=window.open('','_blank');
  if(!win){fl('fInfo','Разрешите всплывающие окна для печати');return;}
  win.document.write('<p>Готовим QR-коды для печати…</p>');
  try{const tokens=await permanentQrTokens([table]);printQrCards(win,tokens,copies);}
  catch(e){console.error('print QR',e);win.close();fl('fErr','Не удалось подготовить QR-коды. Повторите попытку.');}
}
export function openQrPicker(){
  const TABLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,'PS1','PS2'];
  const overlay=document.getElementById('qrPickerOverlay');
  const list=document.getElementById('qrPickerList');
  if(!overlay||!list)return;
  list.innerHTML=TABLES.map(t=>
    `<button class="qr-picker-btn" data-qr-table="${escAttr(t)}" type="button">${esc(t)}</button>`
  ).join('');
  overlay.classList.remove('hidden');
  lockScroll();
}
export function closeQrPicker(){document.getElementById('qrPickerOverlay')?.classList.add('hidden');unlockScroll();}

document.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-qr-table]');
  if(!btn)return;
  closeQrPicker();
  await showQR(btn.dataset.qrTable);
});

// ─── CORKAGE FEE ─────────────────────────────────────
const CORKAGE_TYPES=[
  {emoji:'🍺',label:'Пиво / Лимонады / Напитки',price:100},
  {emoji:'🍷',label:'Вино / Шампанское',price:700},
  {emoji:'🥃',label:'Крепкий алкоголь',price:1000},
];
let _corkageTable=null;
let _corkageQtys=[0,0,0];
let _corkageInitial=[0,0,0];

function _renderCorkage(){
  const itemsEl=document.getElementById('corkageItems');
  if(itemsEl)itemsEl.innerHTML=CORKAGE_TYPES.map((t,i)=>{
    const q=_corkageQtys[i];
    const init=_corkageInitial[i];
    const canDec=q>0;
    const diff=q-init;
    const existingHint=init>0?`<span class="corkage-hint">(было ${init}${diff!==0?` → ${q}`:''})</span>`:'';
    return`<div class="corkage-row type-${i}">
      <div class="corkage-main">
        <div class="corkage-name">${t.emoji} ${t.label}${existingHint}</div>
        <div class="corkage-price">${t.price} ₽</div>
      </div>
      <div class="corkage-stepper type-${i}${q?' active':''}">
        <button class="corkage-action" data-corkage-index="${i}" data-corkage-delta="-1" ${canDec?'':'disabled'} type="button">−</button>
        <div class="corkage-qty">${q||'·'}</div>
        <button class="corkage-action" data-corkage-index="${i}" data-corkage-delta="1" type="button">+</button>
      </div>
    </div>`;
  }).join('');
  const totalNew=CORKAGE_TYPES.reduce((s,t,i)=>s+t.price*(_corkageQtys[i]-_corkageInitial[i]),0);
  const hasChange=CORKAGE_TYPES.some((t,i)=>_corkageQtys[i]!==_corkageInitial[i]);
  const totalEl=document.getElementById('corkageTotal');
  if(totalEl){
    if(totalNew>0)totalEl.textContent=`ДОБАВИТЬ: +${totalNew} ₽`;
    else if(totalNew<0)totalEl.textContent=`УБРАТЬ: ${totalNew} ₽`;
    else if(hasChange)totalEl.textContent='ОБНОВИТЬ';
    else totalEl.textContent='';
  }
  const btn=document.getElementById('corkageConfirmBtn');
  if(btn){btn.disabled=!hasChange;btn.textContent=totalNew<0?'УБРАТЬ':totalNew>0?'ДОБАВИТЬ':'СОХРАНИТЬ';}
}

document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-corkage-delta]');
  if(!btn)return;
  corkageAdj(Number(btn.dataset.corkageIndex),Number(btn.dataset.corkageDelta));
});

export function corkageAdj(i,delta){
  _corkageQtys[i]=Math.max(0,_corkageQtys[i]+delta);
  _renderCorkage();
}

export function _quickCorkagePick(tNum){_quickCorkageOpen=false;openCorkagePicker(tNum);}
export function openCorkagePicker(tNum){
  _corkageTable=tNum;
  const date=todayStr();
  const meta=getTMeta(date,tNum);
  const sid=meta.sid||'default';
  _corkageInitial=[0,0,0];
  S.orders.forEach(o=>{
    if(o.date!==date||String(o.table)!==String(tNum)||(o.sid||'default')!==sid)return;
    (o.items||[]).forEach(it=>{
      for(let i=0;i<CORKAGE_TYPES.length;i++){
        if(it.name===`Пробковый сбор — ${CORKAGE_TYPES[i].label}`)_corkageInitial[i]+=it.qty;
      }
    });
  });
  _corkageQtys=[..._corkageInitial];
  const sub=document.getElementById('corkageSub');
  if(sub)sub.textContent='Стол '+tNum+(_corkageInitial.some(q=>q>0)?' · уже добавлено':'');
  _renderCorkage();
  document.getElementById('corkageOverlay').classList.remove('hidden');
  lockScroll();
}
export function closeCorkageModal(){
  document.getElementById('corkageOverlay').classList.add('hidden');
  unlockScroll();_corkageTable=null;
}
export async function confirmCorkage(){
  if(!_corkageTable)return;
  const tNum=_corkageTable;
  const deltas=CORKAGE_TYPES.map((t,i)=>_corkageQtys[i]-_corkageInitial[i]);
  if(deltas.every(d=>d===0)){closeCorkageModal();return;}
  closeCorkageModal();
  const date=todayStr();const meta=getTMeta(date,tNum);
  const sid=meta.sid||(meta.sid=Date.now().toString(36));
  await fbUpdate('tables/'+date+'_'+tNum,meta);
  const upd={};
  let totalChange=0;

  // 1) Уменьшение — урезаем/удаляем существующие позиции пробки
  for(let i=0;i<CORKAGE_TYPES.length;i++){
    let toRemove=-deltas[i];if(toRemove<=0)continue;
    const t=CORKAGE_TYPES[i];const targetName=`Пробковый сбор — ${t.label}`;
    const matches=[];
    S.orders.forEach(o=>{
      if(o.date!==date||String(o.table)!==String(tNum)||(o.sid||'default')!==sid)return;
      (o.items||[]).forEach(it=>{if(it.name===targetName)matches.push({order:o,item:it});});
    });
    matches.sort((a,b)=>(b.order.createdAt||0)-(a.order.createdAt||0));
    for(const{order,item}of matches){
      if(toRemove<=0)break;
      const cur=item.qty||0;
      if(cur<=toRemove){
        upd[`orders/${order.id}`]=null;
        toRemove-=cur;totalChange-=cur*t.price;
      } else {
        const newQty=cur-toRemove;
        const itemKey=item._fbKey||item.id;
        upd[`orders/${order.id}/items/${itemKey}/qty`]=newQty;
        upd[`orders/${order.id}/note`]=`${newQty*t.price}₽`;
        totalChange-=toRemove*t.price;toRemove=0;
      }
    }
  }
  if(Object.keys(upd).length)await update(ref(db),upd);

  // 2) Увеличение — создаём новые заказы на дельту
  for(let i=0;i<CORKAGE_TYPES.length;i++){
    const q=deltas[i];if(q<=0)continue;
    const t=CORKAGE_TYPES[i];
    const num=await nextOrderNum();
    const newRef=push(ref(db,'orders'));
    const itemId=Date.now().toString(36)+'_cork'+i;
    const newOrder={id:newRef.key,table:tNum,items:{[itemId]:{id:itemId,name:`Пробковый сбор — ${t.label}`,qty:q,price:t.price,status:'done',doneAt:Date.now()}},note:`${t.price*q}₽`,priority:'normal',status:'done',doneAt:Date.now(),createdAt:Date.now(),num,date,sid};
    await update(ref(db,'orders/'+newRef.key),newOrder);
    totalChange+=t.price*q;
  }
  const sign=totalChange>=0?'+':'';
  fl('fOk',`✅ Пробковый сбор ${sign}${totalChange}₽ — Стол ${tNum}`);
}

// ─── DELIVERY LOG ─────────────────────────────────────
function _logEntriesSorted(){
  return Object.entries(S.deliveryLog||{}).map(([k,v])=>({k,...v})).sort((a,b)=>(b.at||0)-(a.at||0));
}

export function renderDeliveryLogSidebar(){
  const el=document.getElementById('sidebarLogList');if(!el)return;
  const entries=_logEntriesSorted().slice(0,5);
  if(!entries.length){el.innerHTML='<div class="sidebar-log-empty">Пусто за сутки</div>';return;}
  el.innerHTML=entries.map(e=>`<div class="sidebar-log-row"><span class="sidebar-log-time">${fmt(e.at)}</span><span class="sidebar-log-text" title="${escAttr(e.name)} · #${escAttr(e.orderNum||'?')} · Стол ${escAttr(e.table)} · ${escAttr(e.qty)}шт"><b>${esc(e.table)}</b> · ${esc(shortItemName(e.name||''))} <span>×${esc(e.qty)}</span></span></div>`).join('');
}

export function openDeliveryLog(){
  const entries=_logEntriesSorted();
  const d=document.createElement('div');
  d.className='app-modal-overlay';
  const list=entries.length?entries.map(e=>`<div class="delivery-log-row"><span class="delivery-log-time">${fmt(e.at)}</span><span class="delivery-log-name">${esc(shortItemName(e.name||''))}</span><span class="delivery-log-info">#${e.orderNum||'?'} · Стол ${e.table} · ${e.qty}шт</span></div>`).join(''):'<div class="delivery-log-empty">Нет доставок за последние 24 часа</div>';
  d.innerHTML=`<div class="app-modal-panel delivery-log-panel">
    <div class="delivery-log-head">
      <div class="delivery-log-title">📜 ЛОГ ДОСТАВОК</div>
      <div class="delivery-log-meta">за последние 24ч · ${entries.length} ${pl(entries.length,'событие','события','событий')}</div>
    </div>
    <div class="delivery-log-list">${list}</div>
    <div class="app-modal-actions">
      <button id="_dlClose" class="app-modal-btn">Закрыть</button>
    </div>
  </div>`;
  document.body.appendChild(d);
  d.querySelector('#_dlClose').onclick=()=>document.body.removeChild(d);
  d.addEventListener('click',e=>{if(e.target===d)document.body.removeChild(d);});
}

// ─── TABLE NOTE ───────────────────────────────────────
export async function editTableNote(date,tNum){
  const meta=getTMeta(date,tNum);
  const current=meta.note||'';
  const result=await new Promise(resolve=>{
    const d=document.createElement('div');
    d.className='app-modal-overlay';
    d.innerHTML=`<div class="app-modal-panel">
      <div class="app-modal-title">📝 ЗАМЕТКА К СТОЛУ ${esc(String(tNum))}</div>
      <div class="app-modal-hint">Видна всем — бармен/официант/менеджер</div>
      <textarea id="_tnInp" class="app-modal-textarea" placeholder="ДР, столик у окна, аллергия, особые пожелания...">${esc(current)}</textarea>
      <div class="app-modal-actions split">
        ${current?`<button id="_tnDel" class="app-modal-btn danger">🗑 Удалить</button>`:'<span></span>'}
        <div class="app-modal-action-group">
          <button id="_tnNo" class="app-modal-btn">Отмена</button>
          <button id="_tnOk" class="app-modal-btn primary">СОХРАНИТЬ</button>
        </div>
      </div>
    </div>`;
    document.body.appendChild(d);
    const ta=d.querySelector('#_tnInp');setTimeout(()=>ta.focus(),50);
    d.querySelector('#_tnOk').onclick=()=>{const v=ta.value.trim();document.body.removeChild(d);resolve(v);};
    d.querySelector('#_tnNo').onclick=()=>{document.body.removeChild(d);resolve(null);};
    const del=d.querySelector('#_tnDel');
    if(del)del.onclick=()=>{document.body.removeChild(d);resolve('');};
  });
  if(result===null)return;
  const k=tKey(date,tNum);
  // Гарантируем что у meta есть sid — иначе после перезагрузки стол выпадет из фильтра
  if(!meta.sid){
    const o=S.orders.find(x=>x.date===date&&String(x.table)===String(tNum));
    meta.sid=(o&&o.sid)||Date.now().toString(36);
  }
  if(result)meta.note=result;else delete meta.note;
  // Сохраняем всю мету целиком (а не только поле note) чтобы не создать «огрызок» без sid/status
  const payload={...meta,note:result||null};
  await update(ref(db,'tables/'+k),payload);
  renderTables();
  fl('fOk',result?'📝 Заметка сохранена':'🗑 Заметка удалена');
}

// ─── RENDER TABLES ────────────────────────────────────
export function shiftDate(n){S.viewDate=shiftDS(S.viewDate,n);renderTables();}
export function jumpDate(d){S.viewDate=d;renderTables();}
export function shiftClosedDate(n){S.closedViewDate=shiftDS(S.closedViewDate,n);renderClosed();}
export function jumpClosedDate(d){S.closedViewDate=d;renderClosed();}

function isClosedSession(sid,meta){
  const isCurrent=meta.sid===sid||(!meta.sid&&sid==='default');
  return(isCurrent&&meta.status==='closed')||(meta.closedSessions||[]).some(s=>s.sid===sid);
}

function restoreBillFocusAfterRender(containerId){
  const container=document.getElementById(containerId),button=document.activeElement;
  const card=button?.closest('.table-bill');
  if(!card||!container?.contains(card))return ()=>{};
  const matches=control=>Object.keys(button.dataset).length
    ?Object.entries(button.dataset).every(([key,value])=>control.dataset[key]===value)
    :control.getAttribute('onclick')===button.getAttribute('onclick');
  const cardId=card.id;
  return ()=>{
    const nextCard=document.getElementById(cardId);
    const next=nextCard&&([...nextCard.querySelectorAll('button')].find(matches)||nextCard.querySelector('[data-bill-toggle]'));
    next?.focus({preventScroll:true});
  };
}

export function renderTables(){
  const restoreFocus=restoreBillFocusAfterRender('tablesBillList');
  const expandedIds=new Set(Array.from(document.querySelectorAll('#tablesBillList .tb-body.open'),body=>body.parentElement.id));
  document.getElementById('dateLabel').textContent=dateLbl(S.viewDate);
  const allDates=[...new Set(S.orders.map(o=>o.date).filter(Boolean))].sort((a,b)=>b.localeCompare(a));
  const qnEl=document.getElementById('dateQuickNav');
  if(qnEl)qnEl.innerHTML=allDates.map(d=>`<button onclick="jumpDate('${escAttr(d)}')" class="date-chip${d===S.viewDate?' active':''}">${dateLbl(d)}</button>`).join('');

  const qcEl=document.getElementById('quickCorkageBar');
  if(qcEl){
    if(S.role==='admin'||S.role==='waiter'){
      const tNums=['1','2','3','4','5','6','7','8','9','10','11','12','13','14','15','16','17','PS1','PS2'];
      const tableGrid=_quickCorkageOpen?`<div class="quick-corkage-grid">${tNums.map(t=>`<button onclick="_quickCorkagePick('${escAttr(t)}')" class="quick-corkage-table">${esc(t)}</button>`).join('')}</div>`:'';
      qcEl.innerHTML=`<div class="quick-corkage"><button onclick="toggleQuickCorkage()" class="quick-corkage-toggle${_quickCorkageOpen?' open':''}">🍾 Быстрая пробка <span>${_quickCorkageOpen?'▲':'▼'}</span></button>${tableGrid}</div>`;
    } else {
      qcEl.innerHTML='';
    }
  }

  const dayOrders=S.orders.filter(o=>o.date===S.viewDate);
  const sessionMap={};
  dayOrders.forEach(o=>{
    const meta=getTMeta(S.viewDate,o.table);const sid=o.sid||'default';const k=o.table+'_'+sid;
    if(!sessionMap[k])sessionMap[k]={tNum:o.table,sid,orders:[],meta};
    sessionMap[k].orders.push(o);
  });
  const sessions=Object.values(sessionMap).filter(({sid,meta})=>{
    const isCurrent=meta.sid===sid||(!meta.sid&&sid==='default');
    return isCurrent&&meta.status!=='closed';
  }).sort((a,b)=>{
    if(a.tNum!==b.tNum){const an=parseInt(a.tNum),bn=parseInt(b.tNum);const aIsNum=!isNaN(an),bIsNum=!isNaN(bn);if(aIsNum&&bIsNum)return an-bn;if(aIsNum)return-1;if(bIsNum)return 1;return String(a.tNum).localeCompare(String(b.tNum));}
    return(a.orders[0]?.createdAt||0)-(b.orders[0]?.createdAt||0);
  });
  const closedOrderCount=Object.values(sessionMap).filter(({sid,meta})=>isClosedSession(sid,meta)).reduce((total,s)=>total+s.orders.length,0);
  const historyNotice=closedOrderCount?`<div class="table-history-notice"><p>${closedOrderCount} ${pl(closedOrderCount,'заказ','заказа','заказов')} ${pl(closedOrderCount,'сохранён','сохранены','сохранены')} в разделе «Закрытые».</p><button type="button" class="table-history-link" data-action="showClosedTables" data-date="${escAttr(S.viewDate)}">Посмотреть закрытые заказы</button></div>`:'';
  if(!sessions.length){
    const message=dayOrders.length?(closedOrderCount===dayOrders.length?'Все столы за этот день закрыты.':`Нет открытых столов за ${dateLbl(S.viewDate)}`):`Нет заказов за ${dateLbl(S.viewDate)}`;
    document.getElementById('tablesBillList').innerHTML=`<div class="empty"><div class="ei">🗓️</div><p>${message}</p>${historyNotice}</div>`;return;
  }
  document.getElementById('tablesBillList').innerHTML=historyNotice+sessions.map(({tNum,sid,orders:tOrdersRaw,meta})=>{
    const tOrders=tOrdersRaw.sort((a,b)=>a.createdAt-b.createdAt);
    const isCurrentSession=meta.sid===sid||(!meta.sid&&sid==='default');
    const isOpen=isCurrentSession&&meta.status!=='closed';
    const sumItems=summarizeTableItems(tOrders.flatMap(o=>o.items||[]));
    const totalSum=sumItems.reduce((sum,row)=>sum+row.kopecks,0)/100;
    const sumLines=sumItems.map(x=>`<div class="sum-line"><span class="sum-item">${esc(shortItemName(x.name))}</span><span class="sum-qty">${x.qty} шт.</span><span class="sum-tot">${x.kopecks?x.kopecks/100+'₽':'—'}</span></div>`).join('')+(totalSum?`<div class="sum-line sum-total"><span class="sum-item">ИТОГО</span><span class="sum-qty"></span><span class="sum-tot">${totalSum}₽</span></div>`:'');
    const loggedAt=meta.loggedAt||null;
    const ordersHtml=(()=>{
      const before=loggedAt?tOrders.filter(o=>o.createdAt<=loggedAt):tOrders;
      const after=loggedAt?tOrders.filter(o=>o.createdAt>loggedAt):[];
      const renderOrder=o=>{
        const sico={new:'🕐',making:'🍹',ready:'🟢',done:'✅'}[o.status]||'';
        const note=o.note?`<div class="tbo-note">💬 ${esc(o.note)}</div>`:'';
        const lines=(o.items||[]).map(it=>`<div class="tbo-line${it.status==='done'?' tl-done':''}"><span class="tl-name">${esc(shortItemName(it.name))}</span><span class="tl-qty">${it.qty} шт.</span></div>`).join('');
        return`<div class="tbo-item"><div class="tbo-hdr"><span class="tbo-num">#${esc(o.num)} ${sico}</span><span class="tbo-time">${fmt(o.createdAt)}</span><button class="btn-edit tbo-edit-btn" data-action="edit" data-oid="${escAttr(o.id)}" data-bill="1">✏️</button></div><div class="tbo-lines">${lines}</div>${note}</div>`;
      };
      let html=before.map(renderOrder).join('');
      if(after.length)html+=`<div class="tbo-after-log">🆕 Дозаказ после внесения в систему (${fmt(loggedAt)})</div>`+after.map(renderOrder).join('');
      return html;
    })();
    const closedAt=isCurrentSession?meta.closedAt:undefined;
    const closedLbl=!isOpen&&closedAt?`<span class="tb-closed-time">Оплачен в ${fmt(closedAt)}</span>`:'';
    const totalItems=tOrders.reduce((s,o)=>s+(o.items?o.items.reduce((a,i)=>a+i.qty,0):0),0);
    const safeDate=escAttr(S.viewDate),safeT=escAttr(tNum),safeSid=escAttr(sid);
    const cardId='tb-'+encodeURIComponent(JSON.stringify([S.viewDate,tNum,sid]));
    const expanded=expandedIds.has(cardId);
    const actions=isOpen
      ?`<div class="tb-top-actions"><button class="btn-pay" data-action="closeTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">💳 ЗАКРЫТЬ / ОПЛАЧЕН</button>${(S.role==='waiter'||S.role==='admin')?`<button onclick="showQR('${safeT}')" class="btn-sm btn-qr">📱 QR</button>`:''}</div>`
      :`<button class="btn-reopen" data-action="reopenTable" data-date="${safeDate}" data-tnum="${safeT}">↩ Переоткрыть</button>`;
    const mgmtBtns=`${isOpen&&(S.role==='admin'||S.role==='waiter')?`<button class="btn-sm bu" data-action="cashTransfer" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">Передать на кассу · тест</button>`:''}<button class="btn-sm bu" data-action="renameTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">✏️ Переименовать</button><button class="btn-sm bx" data-action="deleteTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">🗑 Удалить стол</button>`;
    const loggedBtn=(S.role==='admin'||S.role==='waiter')&&isOpen?loggedAt?`<div class="tb-logged-actions"><button class="btn-sm bu" data-action="logTable" data-date="${safeDate}" data-tnum="${safeT}">📋 Вбили дозаказ</button><button class="btn-sm tb-unlog-btn" data-action="unlogTable" data-date="${safeDate}" data-tnum="${safeT}">✅ Вбито ${fmt2(loggedAt)} — отменить</button></div>`:`<button class="btn-sm bu" data-action="logTable" data-date="${safeDate}" data-tnum="${safeT}">📋 Вбили в систему</button>`:'';
    const corkageBtn=(S.role==='admin'||S.role==='waiter')&&isOpen?`<button class="btn-sm btn-corkage" onclick="openCorkagePicker('${safeT}')">🍾 Пробка</button>`:'';
    const noteBtn=isOpen?`<button class="btn-sm btn-note${meta.note?' active':''}" onclick="editTableNote('${safeDate}','${safeT}')">📝 ${meta.note?'Заметка ✓':'Заметка'}</button>`:'';
    const tableNoteHtml=meta.note?`<div class="table-note">📝 ${esc(meta.note)}</div>`:'';
    const headerNoteHint=meta.note?`<span class="tb-note-hint">📝</span>`:'';
    return`<div class="table-bill ${isOpen?'':'closed'}" id="${escAttr(cardId)}"><button type="button" class="tb-header" data-bill-toggle aria-controls="body-${escAttr(cardId)}" aria-expanded="${expanded}"><div class="tb-left"><div class="tb-num"><small>СТОЛ</small>${esc(tNum)}${headerNoteHint}</div><div class="tb-meta"><b>${tOrders.length} ${pl(tOrders.length,'заказ','заказа','заказов')} · ${totalItems} позиц.</b> с ${fmt(tOrders[0]?.createdAt)}${closedLbl}</div></div><div class="tb-state-wrap"><span class="tb-st ${isOpen?'tb-open':'tb-closed'}">${isOpen?'🟢 Открыт':'✅ Оплачен'}</span><span class="tb-chev${expanded?' open':''}" id="chev-${escAttr(cardId)}">▼</span></div></button><div class="tb-body${expanded?' open':''}" id="body-${escAttr(cardId)}">${tableNoteHtml}${ordersHtml}<div class="tb-summary"><h4>📋 ИТОГО</h4>${sumLines||'<div class="tb-summary-empty">Нет позиций</div>'}</div><div class="tb-actions">${actions}${loggedBtn}${corkageBtn}${noteBtn}${mgmtBtns}</div></div></div>`;
  }).join('');
  restoreFocus();
}

export function renderClosed(){
  const restoreFocus=restoreBillFocusAfterRender('closedTablesList');
  const expandedIds=new Set(Array.from(document.querySelectorAll('#closedTablesList .tb-body.open'),body=>body.parentElement.id));
  const lbl=document.getElementById('closedDateLabel');
  if(lbl)lbl.textContent=dateLbl(S.closedViewDate);
  const allDates=[...new Set(S.orders.map(o=>o.date).filter(Boolean))].sort((a,b)=>b.localeCompare(a));
  const qnEl=document.getElementById('closedDateQuickNav');
  if(qnEl)qnEl.innerHTML=allDates.map(d=>`<button onclick="jumpClosedDate('${escAttr(d)}')" class="date-chip${d===S.closedViewDate?' active':''}">${dateLbl(d)}</button>`).join('');
  const listEl=document.getElementById('closedTablesList');if(!listEl)return;
  const dayOrders=S.orders.filter(o=>o.date===S.closedViewDate);
  const sessionMap={};
  dayOrders.forEach(o=>{
    const meta=getTMeta(S.closedViewDate,o.table);const sid=o.sid||'default';const k=o.table+'_'+sid;
    if(!sessionMap[k])sessionMap[k]={tNum:o.table,sid,orders:[],meta};sessionMap[k].orders.push(o);
  });
  const closedSessions=Object.values(sessionMap).filter(({sid,meta})=>isClosedSession(sid,meta)).sort((a,b)=>{
    const getCA=(s)=>{if(s.meta.sid===s.sid&&s.meta.closedAt)return s.meta.closedAt;const h=(s.meta.closedSessions||[]).find(x=>x.sid===s.sid);return h?.closedAt||0;};
    return getCA(b)-getCA(a);
  });
  if(!closedSessions.length){listEl.innerHTML=`<div class="empty"><div class="ei">🗓️</div><p>Нет закрытых столов за ${dateLbl(S.closedViewDate)}</p></div>`;return;}
  listEl.innerHTML=closedSessions.map(({tNum,sid,orders:tOrdersRaw,meta})=>{
    const tOrders=tOrdersRaw.sort((a,b)=>a.createdAt-b.createdAt);
    const isCurrent=meta.sid===sid||(!meta.sid&&sid==='default');
    const closedSessionHist=(meta.closedSessions||[]).find(s=>s.sid===sid);
    const closedAt=isCurrent?meta.closedAt:closedSessionHist?.closedAt;
    const autoClosed=isCurrent?meta.autoClosed:closedSessionHist?.autoClosed;
    const items=tOrders.flatMap(o=>o.items||[]);
    const pendingMap=Object.create(null);
    for(const item of items.filter(item=>item.status!=='done')){
      const key=item.name.trim().toLowerCase();
      pendingMap[key]??={name:item.name,qty:0};
      pendingMap[key].qty+=Number(item.qty);
    }
    const doneItems=summarizeTableItems(items.filter(item=>item.status==='done'));
    const totalSum=doneItems.reduce((sum,row)=>sum+row.kopecks,0)/100;
    const sumLines=[...doneItems.map(x=>`<div class="sum-line"><span class="sum-item">${esc(shortItemName(x.name))}</span><span class="sum-qty">${x.qty} шт.</span><span class="sum-tot">${x.kopecks?x.kopecks/100+'₽':'—'}</span></div>`),...Object.values(pendingMap).sort((a,b)=>a.name.localeCompare(b.name)).map(x=>`<div class="sum-line muted"><span class="sum-item strike">${esc(shortItemName(x.name))}</span><span class="sum-qty">${x.qty}</span><span class="sum-tot">не отдано</span></div>`),totalSum?`<div class="sum-line sum-total"><span class="sum-item">ИТОГО</span><span class="sum-qty"></span><span class="sum-tot">${totalSum}₽</span></div>`:''].join('');
    const ordersHtml=tOrders.map(o=>{const sico={new:'🕐',making:'🍹',ready:'🟢',done:'✅'}[o.status]||'';const note=o.note?`<div class="tbo-note">💬 ${esc(o.note)}</div>`:'';const lines=(o.items||[]).map(it=>`<div class="tbo-line${it.status==='done'?' tl-done':''}"><span class="tl-name">${esc(shortItemName(it.name))}</span><span class="tl-qty">${it.qty} шт.</span></div>`).join('');return`<div class="tbo-item"><div class="tbo-hdr"><span class="tbo-num">#${esc(o.num)} ${sico}</span><span class="tbo-time">${fmt(o.createdAt)}</span><button class="btn-edit tbo-edit-btn" data-action="edit" data-oid="${escAttr(o.id)}" data-bill="1">✏️</button></div><div class="tbo-lines">${lines}</div>${note}</div>`;}).join('');
    const totalItems=tOrders.reduce((s,o)=>s+(o.items?o.items.reduce((a,i)=>a+i.qty,0):0),0);
    const safeDate=escAttr(S.closedViewDate),safeT=escAttr(tNum),safeSid=escAttr(sid);
    const cardId='cl-'+encodeURIComponent(JSON.stringify([S.closedViewDate,tNum,sid]));
    const expanded=expandedIds.has(cardId);
    return`<div class="table-bill closed" id="${escAttr(cardId)}"><button type="button" class="tb-header" data-bill-toggle aria-controls="body-${escAttr(cardId)}" aria-expanded="${expanded}"><div class="tb-left"><div class="tb-num"><small>СТОЛ</small>${esc(tNum)}</div><div class="tb-meta"><b>${tOrders.length} ${pl(tOrders.length,'заказ','заказа','заказов')} · ${totalItems} позиц.</b> с ${fmt(tOrders[0]?.createdAt)}${closedAt?`<span class="tb-paid-time">✅ Закрыт в ${fmt(closedAt)}</span>`:''}</div></div><div class="tb-state-wrap"><span class="tb-st tb-closed">${autoClosed?'⏱ Закрыт автоматически':'✅ Оплачен'}</span><span class="tb-chev${expanded?' open':''}" id="chev-${escAttr(cardId)}">▼</span></div></button><div class="tb-body${expanded?' open':''}" id="body-${escAttr(cardId)}">${ordersHtml}<div class="tb-summary"><h4>📋 ИТОГО</h4>${sumLines||'<div class="tb-summary-empty">Нет позиций</div>'}</div><div class="tb-actions"><button class="btn-reopen" data-action="reopenTable" data-date="${safeDate}" data-tnum="${safeT}">↩ Переоткрыть</button><button class="btn-sm bu" data-action="renameTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">✏️ Переименовать</button><button class="btn-sm bx" data-action="deleteTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">🗑 Удалить стол</button></div></div></div>`;
  }).join('');
  restoreFocus();
}
