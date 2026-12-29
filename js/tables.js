import{visitPricePending}from'./bill-prices.js';
import{S}from'./state.js';
import{db,ref,update,push,runTransaction,get,query,orderByChild,equalTo}from'./firebase.js';
import{todayStr,dateLbl,shiftDS,fmt,fmt2,esc,escAttr,pl,fl,showConfirm,lockScroll,unlockScroll,itemKey,itemExtraPrice,normalizeOrder,aggStatus}from'./utils.js';
import{BUILTIN_MENU}from'./menu-data.js';
import{nextOrderNum}from'./counters.js';
import{commitVisitChange,visitChanged}from'./visit-writes.js';
import{buildSettlementBill,cashPath,isCashCup}from'./cash-bill.js';
import{savedMenuPrice}from'./menu.js';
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

// A reopened visit may still have the settlement from its previous closure.
export function settledLines(order){
  const meta=S.tablesMeta[tKey(order.date,order.table)],sid=order.sid||'default';
  if(!meta||!order.settlement?.closedAt)return null;
  const current=(meta.sid||'default')===sid;
  const visit=current?meta:meta.closedSessions?.find(entry=>entry.sid===sid);
  if(!visit||visit.autoClosed||(current&&meta.status!=='closed')||visit.closedAt!==order.settlement.closedAt)return null;
  // Firebase omits empty arrays for orders containing only cups.
  return order.settlement.lines||[];
}

function pendingLines(items){
  return summarizeTableItems(items.filter(item=>item.status!=='done'));
}

function visitSignature(orders){
  return JSON.stringify(orders.map(order=>[order.id,order.revision,order.items.map(item=>
    [item._fbKey,item.name,item.qty,item.price,item.status])]).sort(([a],[b])=>a.localeCompare(b)));
}

async function ordersForDate(date){
  const snapshot=await get(query(ref(db,'orders'),orderByChild('date'),equalTo(date)));
  return snapshot.val()||{};
}

async function paymentPrompt(bill,orders){
  const transfer=(await get(ref(db,cashPath+'/'+bill.date+'/'+bill.id))).val();
  const amount=(bill.total/100).toLocaleString('ru-RU')+' ₽';
  const lines=['Полный счёт — '+amount+'.'];
  if(transfer&&transfer.state!=='cleared'&&transfer.digest!==bill.digest){
    lines.push('Состав отличается от последней передачи на Эвотор. Сверьте позиции и сумму с чеком кассы.');
  }
  if(bill.estimated)lines.push('Для позиций без сохранённой цены взята цена меню.');
  const pending=pendingLines(orders.flatMap(order=>order.items));
  if(pending.length){
    lines.push('Осталось отнести',...pending.map(row=>'• '+row.name+' × '+row.qty),
      'Эти позиции останутся в очереди до выдачи.');
  }
  lines.push(bill.total?'Подтвердите, что получили '+amount+'.':'В счёте нет платных позиций. Закрыть стол без оплаты?');
  return showConfirm('💳 Закрыть стол '+bill.table+'?',lines.join('\n'),bill.total?'ОПЛАЧЕНО · '+amount:'ЗАКРЫТЬ БЕЗ ОПЛАТЫ');
}

const closingVisits=new Set();
export async function closeTable(date,tNum,sid){
  const key=tKey(date,tNum),expected=S.tablesMeta[key];
  const sessionId=sid||expected?.sid||'default';
  const visible=S.orders.filter(o=>o.date===date&&String(o.table)===String(tNum)&&(o.sid||'default')===sessionId);
  if(!expected||expected.status!=='open'||(expected.sid||'default')!==sessionId){fl('fInfo',visitChanged);return;}
  if(visitPricePending(date,tNum,sessionId)){fl('fInfo','Идёт пересчёт цен. Повторите закрытие после обновления суммы.');return;}
  if(closingVisits.has(key))return;
  closingVisits.add(key);
  try{
    const bill=await buildSettlementBill({date,table:tNum,sid:sessionId,orders:visible,priceFor:savedMenuPrice});
    if(!await paymentPrompt(bill,visible))return;
    const meta=(await get(ref(db,'tables/'+key))).val();
    if(!meta||meta.status!=='open'||(meta.sid||'default')!==sessionId||meta.openedAt!==expected.openedAt||
      meta.billRevision!==expected.billRevision)throw Error(visitChanged);
    const selected=visitOrders(await ordersForDate(date),tNum,sessionId);
    const fresh=selected.map(([id,raw])=>normalizeOrder({...raw,id}));
    if(visitSignature(visible)!==visitSignature(fresh)||visitPricePending(date,tNum,sessionId))throw Error(visitChanged);
    const confirmed=await buildSettlementBill({date,table:tNum,sid:sessionId,orders:fresh,priceFor:savedMenuPrice});
    if(confirmed.digest!==bill.digest)throw Error(visitChanged);

    const closedAt=Date.now(),path='tables/'+key+'/';
    const sessions=(meta.closedSessions||[]).filter(visit=>visit.sid!==sessionId);
    sessions.push({sid:sessionId,closedAt,...(meta.openedAt?{openedAt:meta.openedAt}:{})});
    const writes={[path+'status']:'closed',[path+'closedAt']:closedAt,[path+'autoClosed']:null,[path+'closedSessions']:sessions};
    // Keep prices in staff-only order records. Serving a drink only changes its live status.
    for(const [id] of selected)writes['orders/'+id+'/settlement']={closedAt,lines:[]};
    for(const [id,,productId,name,qty,kopecks] of bill.rows){
      writes['orders/'+id+'/settlement'].lines.push({productId,name,qty,price:kopecks/100});
    }
    await commitVisitChange({key,meta,orders:selected,writes});
    fl('fOk','✅ Стол '+tNum+' закрыт');
  }catch(error){
    if(error.message===visitChanged){fl('fInfo',visitChanged);return;}
    fl('fErr','Не удалось закрыть стол. '+error.message);
  }finally{closingVisits.delete(key);}
}

export async function reopenTable(date,tNum,requestedSid){
  const key=tKey(date,tNum),token=genToken(),openedAt=Date.now();
  try{
    const saved=await runTransaction(ref(db,'tables/'+key),current=>{
      if(!current)return;
      const sid=current.sid||'default';
      if(current.status!=='closed'||(requestedSid&&requestedSid!==sid))return;
      const next={...current,status:'open',openedAt,token,closedSessions:(current.closedSessions||[]).filter(s=>s.sid!==sid)};
      delete next.closedAt;delete next.autoClosed;
      return next;
    },{applyLocally:false});
    if(!saved.committed){fl('fInfo','У стола уже другое посещение. Проверьте текущий счёт.');return;}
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
function visitOrders(orders,tNum,sid){
  return Object.entries(orders||{}).filter(([,order])=>String(order.table)===String(tNum)&&(order.sid||'default')===sid);
}

function visitAfterRemoval(meta,sid,orders){
  const closedSessions=(meta.closedSessions||[]).filter(visit=>visit.sid!==sid&&visitOrders(orders,meta.tNum,visit.sid).length);
  const previous=closedSessions[closedSessions.length-1];
  if(!previous)return null;
  return {date:meta.date,tNum:meta.tNum,status:'closed',token:genToken(),...previous,closedSessions};
}

async function changeTableVisit(date,tNum,sid,newTNum,expectedSignature){
  const key=tKey(date,tNum);
  const destination=newTNum?tKey(date,newTNum):null;
  // Read the revision first so that a new order during the query invalidates this write.
  const meta=(await get(ref(db,'tables/'+key))).val();
  const [orders,targetSnap]=await Promise.all([ordersForDate(date),destination?get(ref(db,'tables/'+destination)):null]);
  const selected=visitOrders(orders,tNum,sid);
  if(!selected.length)throw Error('Посещение изменилось. Откройте актуальный список столов.');
  if(expectedSignature&&expectedSignature!==visitSignature(selected.map(([id,raw])=>normalizeOrder({...raw,id}))))throw Error(visitChanged);
  if(destination&&(targetSnap.exists()||Object.values(orders||{}).some(order=>String(order.table)===newTNum))){
    throw Error('Номер '+newTNum+' уже занят. Выберите другой номер.');
  }

  const writes={};
  let stock=[];
  if(destination){
    const history=meta?.closedSessions?.find(visit=>visit.sid===sid);
    const current=(meta?.sid||'default')===sid;
    const moved=current&&meta?{...meta,closedSessions:[]}:{status:'closed',sid,...history};
    writes['tables/'+destination]={...moved,date,tNum:newTNum,token:genToken()};
  }else{
    stock=selected.flatMap(([,raw])=>normalizeOrder({...raw}).items)
      .map(item=>({...item,qty:-Number(item.qty)}));
  }
  if(meta&&(meta.sid||'default')===sid){
    writes['tables/'+key]=visitAfterRemoval({...meta,date,tNum:String(tNum)},sid,orders);
  }
  for(const [id] of selected)writes['orders/'+id+(destination?'/table':'')]=destination?newTNum:null;
  await commitVisitChange({key,meta,orders:selected,writes,destination,stock,touch:false});
}

export async function doRenameTable(date,oldTNum,sid,newTNum){
  newTNum=String(newTNum||'').trim().toUpperCase();
  if(!newTNum||newTNum===String(oldTNum).trim().toUpperCase())return;
  if(/[.#$\[\]/\u0000-\u001f\u007f]/.test(newTNum)){fl('fErr','В названии стола недопустимый символ.');return;}
  try{
    await changeTableVisit(date,oldTNum,sid||'default',newTNum);
    fl('fOk','✅ Стол '+oldTNum+' → '+newTNum);
  }catch(error){fl('fErr',error.message);}
}
export async function deleteTable(date,tNum,sid){
  const visitId=sid||'default';
  const visible=S.orders.filter(o=>o.date===date&&String(o.table)===String(tNum)&&(o.sid||'default')===visitId);
  const count=visible.length,signature=visitSignature(visible);
  const ok=await showConfirm('🗑 Удалить посещение стола '+tNum+'?',
    'Будет удалено '+count+' '+pl(count,'заказ','заказа','заказов')+' этого посещения.');
  if(!ok)return;
  try{
    await changeTableVisit(date,tNum,visitId,null,signature);
    fl('fOk','🗑 Посещение стола '+tNum+' удалено');
  }catch(error){fl('fErr',error.message);}
}

async function updateOpenVisit(key,expected,fields){
  try{
    const result=await runTransaction(ref(db,'tables/'+key),current=>{
      if(!current||current.status!=='open'||current.sid!==expected.sid||current.openedAt!==expected.openedAt)return;
      return {...current,...fields};
    },{applyLocally:false});
    if(!result.committed)fl('fInfo',visitChanged);
    return result.committed;
  }catch{fl('fErr','Не удалось сохранить изменение стола. Проверьте соединение.');return false;}
}
export async function logTable(date,tNum){
  const key=tKey(date,tNum),loggedAt=Date.now();
  if(await updateOpenVisit(key,S.tablesMeta[key],{loggedAt}))fl('fOk','📋 Стол '+tNum+' — внесено в систему в '+fmt2(loggedAt));
}
export async function unlogTable(date,tNum){
  const key=tKey(date,tNum);
  if(await updateOpenVisit(key,S.tablesMeta[key],{loggedAt:null}))fl('fInfo','↩ Отметка «вбили в систему» снята');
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
let _corkageTable=null,_corkageVisit=null;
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
export function openCorkagePicker(tNum,visitDate=todayStr()){
  _corkageTable=tNum;
  const date=visitDate;
  const key=tKey(date,tNum),meta=S.tablesMeta[key];
  const sid=meta?.sid||'default';
  _corkageVisit={key,date,sid,billRevision:meta?.billRevision,openedAt:meta?.openedAt||0,status:meta?.status||'missing'};
  _corkageInitial=[0,0,0];
  if(meta?.status==='open')S.orders.forEach(o=>{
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
function reduceCorkage(raw,remaining){
  const removed=CORKAGE_TYPES.map(()=>0);
  const items=normalizeOrder({...raw}).items;
  let cost=0;
  const kept=[];
  for(const item of items){
    const index=CORKAGE_TYPES.findIndex(type=>item.name==='Пробковый сбор — '+type.label);
    const qty=index<0?0:Math.min(Number(item.qty)||0,remaining[index]-removed[index]);
    if(qty){
      removed[index]+=qty;
      cost+=qty*(item.price??CORKAGE_TYPES[index].price);
    }
    if(!qty)kept.push(item);
    else if(item.qty>qty)kept.push({...item,qty:item.qty-qty});
  }
  if(!removed.some(Boolean))return;
  removed.forEach((qty,index)=>{remaining[index]-=qty;});
  if(!kept.length)return null;
  const next={...raw,revision:push(ref(db,'orders')).key,items:Object.fromEntries(kept.map(({_fbKey,...item})=>[_fbKey,item])),status:aggStatus(kept)};
  if(next.status!=='done')delete next.doneAt;
  if(typeof raw.total==='number')next.total=raw.total-cost;
  if(items.length===1&&/^\d+[.,]?\d*₽$/.test(raw.note||'')){
    next.note=(kept[0].qty*(kept[0].price??CORKAGE_TYPES[removed.findIndex(Boolean)].price))+'₽';
  }
  return next;
}

export async function confirmCorkage(){
  if(!_corkageTable)return;
  const tNum=_corkageTable,date=_corkageVisit.date,key=tKey(date,tNum);
  const deltas=CORKAGE_TYPES.map((_,i)=>_corkageQtys[i]-_corkageInitial[i]);
  const expected=_corkageVisit;
  closeCorkageModal();
  if(deltas.every(d=>d===0))return;
  try{
    const meta=(await get(ref(db,'tables/'+key))).val();
    const sid=meta?.sid||'default';
    if(meta?.billRevision!==expected.billRevision||key!==expected.key||sid!==expected.sid||(meta?.openedAt||0)!==expected.openedAt||(meta?.status||'missing')!==expected.status){
      throw Error('Посещение изменилось. Откройте пробковый сбор заново.');
    }

    const writes={},changed=[];
    const remaining=deltas.map(delta=>Math.max(0,-delta));
    if(remaining.some(Boolean)){
      const snapshot=await get(query(ref(db,'orders'),orderByChild('date'),equalTo(date)));
      const candidates=visitOrders(snapshot.val(),tNum,sid)
        .sort(([,a],[,b])=>(b.createdAt||0)-(a.createdAt||0));
      for(const [id,raw] of candidates){
        if(!remaining.some(Boolean))break;
        const next=reduceCorkage(raw,remaining);
        if(next===undefined)continue;
        writes['orders/'+id]=next;
        changed.push([id,raw]);
      }
      if(remaining.some(Boolean))throw Error('Количество сбора изменилось. Откройте пробковый сбор заново.');
    }

    if(deltas.some(delta=>delta>0)){
      const createdAt=Date.now();
      const newVisit=!meta||meta.status!=='open';
      const firstOrder=push(ref(db,'orders')).key;
      const visitId=newVisit?firstOrder:sid;
      if(newVisit){
        const closedSessions=[...(meta?.closedSessions||[])];
        if(meta&&!closedSessions.some(visit=>visit.sid===sid))closedSessions.push({sid,openedAt:meta.openedAt||createdAt,closedAt:meta.closedAt||createdAt});
        writes['tables/'+key]={date,tNum:String(tNum),sid:visitId,status:'open',token:genToken(),openedAt:createdAt,closedSessions};
      }
      for(const [i,type] of CORKAGE_TYPES.entries()){
        const qty=deltas[i];
        if(qty<=0)continue;
        const id=Object.prototype.hasOwnProperty.call(writes,'orders/'+firstOrder)?push(ref(db,'orders')).key:firstOrder;
        const num=await nextOrderNum(),itemId='cork'+i;
        const item={id:itemId,name:'Пробковый сбор — '+type.label,qty,price:type.price,status:'done',doneAt:createdAt};
        writes['orders/'+id]={id,table:tNum,items:{[itemId]:item},note:(qty*type.price)+'₽',priority:'normal',status:'done',doneAt:createdAt,createdAt,num,date,sid:visitId};
        writes['staffReceipts/'+id]={num,tableKey:key,sid:visitId,previousSid:sid,previousStatus:expected.status,previousOpenedAt:expected.openedAt};
      }
      if(newVisit)writes['tables/'+key].billRevision=firstOrder;
      else if(!changed.length)writes['tables/'+key+'/billRevision']=firstOrder;
    }
    if(changed.length)await commitVisitChange({key,meta,orders:changed,writes});
    else await update(ref(db),writes);
    fl('fOk','✅ Пробковый сбор обновлён · Стол '+tNum);
  }catch(error){console.error('confirmCorkage',error);fl('fErr',error.message);}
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
  if(!await updateOpenVisit(k,meta,{note:result||null}))return;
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
    const sumItems=summarizeTableItems(tOrders.flatMap(o=>o.items||[]).filter(item=>!isCashCup(item.name)));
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
      :`<button class="btn-reopen" data-action="reopenTable" data-sid="${safeSid}" data-date="${safeDate}" data-tnum="${safeT}">↩ Переоткрыть</button>`;
    const mgmtBtns=`${isOpen&&(S.role==='admin'||S.role==='waiter')?`<button class="btn-sm bu" data-action="cashTransfer" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">Передать на кассу · тест</button>`:''}<button class="btn-sm bu" data-action="renameTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">✏️ Переименовать</button><button class="btn-sm bx" data-action="deleteTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">🗑 Удалить стол</button>`;
    const loggedBtn=(S.role==='admin'||S.role==='waiter')&&isOpen?loggedAt?`<div class="tb-logged-actions"><button class="btn-sm bu" data-action="logTable" data-date="${safeDate}" data-tnum="${safeT}">📋 Вбили дозаказ</button><button class="btn-sm tb-unlog-btn" data-action="unlogTable" data-date="${safeDate}" data-tnum="${safeT}">✅ Вбито ${fmt2(loggedAt)} — отменить</button></div>`:`<button class="btn-sm bu" data-action="logTable" data-date="${safeDate}" data-tnum="${safeT}">📋 Вбили в систему</button>`:'';
    const corkageBtn=(S.role==='admin'||S.role==='waiter')&&isOpen?`<button class="btn-sm btn-corkage" onclick="openCorkagePicker('${safeT}','${safeDate}')">🍾 Пробка</button>`:'';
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
    const saved=tOrders.map(settledLines),frozen=saved.every(lines=>lines!==null);
    const billed=frozen?saved.flat():items.filter(item=>!isCashCup(item.name));
    const totals=summarizeTableItems(billed);
    const totalSum=totals.reduce((sum,row)=>sum+row.kopecks,0)/100;
    const pending=pendingLines(items);
    const sumLines=totals.map(row=>'<div class="sum-line"><span class="sum-item">'+esc(shortItemName(row.name))+
      '</span><span class="sum-qty">'+row.qty+' шт.</span><span class="sum-tot">'+row.kopecks/100+'₽</span></div>').join('')+
      '<div class="sum-line sum-total"><span class="sum-item">ИТОГО</span><span class="sum-tot">'+totalSum+'₽</span></div>'+
      (frozen?'':'<p class="em-sub">Расчёт по позициям заказа</p>')+
      (pending.length?'<h4>Осталось отнести</h4>'+pending.map(row=>'<div class="sum-line"><span class="sum-item">'+
        esc(shortItemName(row.name))+'</span><span class="sum-qty">'+row.qty+' шт.</span></div>').join(''):'');
    const ordersHtml=tOrders.map(o=>{const sico={new:'🕐',making:'🍹',ready:'🟢',done:'✅'}[o.status]||'';const note=o.note?`<div class="tbo-note">💬 ${esc(o.note)}</div>`:'';const lines=(o.items||[]).map(it=>`<div class="tbo-line${it.status==='done'?' tl-done':''}"><span class="tl-name">${esc(shortItemName(it.name))}</span><span class="tl-qty">${it.qty} шт.</span></div>`).join('');return`<div class="tbo-item"><div class="tbo-hdr"><span class="tbo-num">#${esc(o.num)} ${sico}</span><span class="tbo-time">${fmt(o.createdAt)}</span></div><div class="tbo-lines">${lines}</div>${note}</div>`;}).join('');
    const totalItems=tOrders.reduce((s,o)=>s+(o.items?o.items.reduce((a,i)=>a+i.qty,0):0),0);
    const safeDate=escAttr(S.closedViewDate),safeT=escAttr(tNum),safeSid=escAttr(sid);
    const cardId='cl-'+encodeURIComponent(JSON.stringify([S.closedViewDate,tNum,sid]));
    const expanded=expandedIds.has(cardId);
    return`<div class="table-bill closed" id="${escAttr(cardId)}"><button type="button" class="tb-header" data-bill-toggle aria-controls="body-${escAttr(cardId)}" aria-expanded="${expanded}"><div class="tb-left"><div class="tb-num"><small>СТОЛ</small>${esc(tNum)}</div><div class="tb-meta"><b>${tOrders.length} ${pl(tOrders.length,'заказ','заказа','заказов')} · ${totalItems} позиц.</b> с ${fmt(tOrders[0]?.createdAt)}${closedAt?`<span class="tb-paid-time">✅ Закрыт в ${fmt(closedAt)}</span>`:''}</div></div><div class="tb-state-wrap"><span class="tb-st tb-closed">${autoClosed?'⏱ Закрыт автоматически':frozen&&totalSum===0?'Закрыт без оплаты':'✅ Оплачен'}</span><span class="tb-chev${expanded?' open':''}" id="chev-${escAttr(cardId)}">▼</span></div></button><div class="tb-body${expanded?' open':''}" id="body-${escAttr(cardId)}">${ordersHtml}<div class="tb-summary"><h4>📋 ИТОГО</h4>${sumLines||'<div class="tb-summary-empty">Нет позиций</div>'}</div><div class="tb-actions"><button class="btn-reopen" data-action="reopenTable" data-sid="${safeSid}" data-date="${safeDate}" data-tnum="${safeT}">↩ Переоткрыть</button><button class="btn-sm bu" data-action="renameTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">✏️ Переименовать</button><button class="btn-sm bx" data-action="deleteTable" data-date="${safeDate}" data-tnum="${safeT}" data-sid="${safeSid}">🗑 Удалить стол</button></div></div></div>`;
  }).join('');
  restoreFocus();
}
