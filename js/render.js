import{isBillOnlyItem}from'./bill-only-items.js';
import{db,ref,query,orderByChild,equalTo,onValue}from'./firebase.js';
import{S}from'./state.js';
import{groupQueueItems,isQueueOrderActive}from'./queue-items.js';
import{esc,escAttr,fmt,dateLbl,empty,setBadge,setEl,todayStr,shiftDS,aggStatus,itemKey,pl,normalizeOrder}from'./utils.js';
import{BUILTIN_MENU}from'./menu-data.js';
import{renderTables,renderClosed,getTMeta,getItemPrice,settledLines}from'./tables.js';

// ─── INSTANT ITEMS (пиво/напитки/закуски) ────────────
export function isInstantItem(name){
  const menu=S.BUILTIN_MENU_LIVE.length?S.BUILTIN_MENU_LIVE:BUILTIN_MENU;
  const key=itemKey(name);
  for(const cat of menu){
    const c=(cat.cat||'').toLowerCase();
    if(c.includes('пиво')||c.includes('напитки')||c.includes('закуски')){
      if((cat.items||[]).some(it=>itemKey(it.name)===key))return true;
    }
  }
  return false;
}

// ─── ITEM ROWS ────────────────────────────────────────
function itemActionFeedback(orderId,item){
  const action=S.pendingItemActions.get(orderId)?.get(item._fbKey||item.id);
  if(!action)return '';
  const confirmed=action.phase==='confirmed';
  const label=confirmed?({making:'✓ В работе',ready:'✓ Готово',done:'✓ Отнесено',new:'✓ Возвращено'}[action.targetStatus]):action.phase==='slow'?'Ожидаю…':'Сохраняю…';
  return `<button class="ib ib-undo" disabled aria-busy="${!confirmed}">${label}</button>`;
}

const lineRenderKey=(orderId,item)=>escAttr(JSON.stringify(['line',orderId,item._fbKey||item.id]));
function feedbackRowStyle(orderId,item){
  const height=S.pendingItemActions.get(orderId)?.get(item._fbKey||item.id)?.rowHeight;
  return height?` style="min-height:${height}px;transition:none"`:'';
}
function feedbackNotice(orderId,item){
  return S.pendingItemActions.get(orderId)?.get(item._fbKey||item.id)?.phase==='slow'?'<span class="queue-row-note" role="status" style="flex-basis:100%">Нет подтверждения от сервера. Повторять нажатие не нужно.</span>':'';
}
function feedbackCardStyle(key,orderIds){
  let height=0;
  for(const id of orderIds)for(const action of S.pendingItemActions.get(id)?.values()||[])height=Math.max(height,action.cardHeights?.get(key)||0);
  return height?` style="min-height:${height}px"`:'';
}

export function barmanItemRow(orderId,it,displayName=it.name){
  const cls={new:'',making:'is-making',ready:'is-ready',done:'is-done'}[it.status]||'';
  const ico={new:'⬜',making:'🍹',ready:'🟢',done:'✅'}[it.status]||'⬜';
  const oid=escAttr(orderId),iid=escAttr(it._fbKey||it.id);
  let btns='';
  if(it.status==='new'){btns=`<button class="ib ib-start" data-oid="${oid}" data-iid="${iid}" data-st="making">🍹 Начал</button><button class="ib ib-barready" data-oid="${oid}" data-iid="${iid}" data-st="ready">🟢 Готово</button>`;}
  else if(it.status==='making'){btns=`<button class="ib ib-barready" data-oid="${oid}" data-iid="${iid}" data-st="ready">🟢 Готово</button><button class="ib ib-undo" data-oid="${oid}" data-iid="${iid}" data-st="new">↩</button>`;}
  else if(it.status==='ready'){btns=`<span class="item-status-chip isc-ready">✓ ждёт офиц.</span><button class="ib ib-undo" data-oid="${oid}" data-iid="${iid}" data-st="making">↩</button>`;}
  btns=itemActionFeedback(orderId,it)||btns;
  return`<div class="item-row ${cls}" data-render-key="${lineRenderKey(orderId,it)}"${feedbackRowStyle(orderId,it)}><span class="item-ico">${ico}</span><span class="item-qty">${esc(it.qty)}</span><span class="item-name">${esc(displayName)}</span><div class="item-btns">${btns}</div>${feedbackNotice(orderId,it)}</div>`;
}

export function waiterItemRow(orderId,it,displayName=it.name){
  const instant=isInstantItem(it.name);
  const needsDeliver=it.status==='ready'||(instant&&it.status!=='done');
  const cls=it.status==='done'?'is-done':needsDeliver?'is-ready':(it.status==='making'&&!instant?'is-making':'');
  const ico={new:'⬜',making:'🍹',ready:'🟢',done:'✅'}[it.status]||'⬜';
  const oid=escAttr(orderId),iid=escAttr(it._fbKey||it.id);
  let btns='';
  if(it.status==='ready'){btns=`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button>`;}
  else if(it.status==='making'){btns=instant?`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button>`:`<span class="item-status-chip isc-making">🍹 готовится</span>`;}
  else if(it.status==='new'){btns=instant?`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button>`:`<span class="item-status-chip isc-waiting">ожидает</span>`;}
  btns=itemActionFeedback(orderId,it)||btns;
  return`<div class="item-row ${cls}" data-render-key="${lineRenderKey(orderId,it)}"${feedbackRowStyle(orderId,it)}><span class="item-ico">${ico}</span><span class="item-qty">${esc(it.qty)}</span><span class="item-name">${esc(displayName)}</span><div class="item-btns">${btns}</div>${feedbackNotice(orderId,it)}</div>`;
}

export function adminItemRow(orderId,it,displayName=it.name){
  const instant=isInstantItem(it.name);
  const needsDeliver=it.status==='ready'||(instant&&it.status!=='done');
  const cls=it.status==='done'?'is-done':needsDeliver?'is-ready':(it.status==='making'&&!instant?'is-making':'');
  const ico={new:'⬜',making:'🍹',ready:'🟢',done:'✅'}[it.status]||'⬜';
  const oid=escAttr(orderId),iid=escAttr(it._fbKey||it.id);
  let btns='';
  if(it.status==='new'){btns=instant?`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button>`:`<button class="ib ib-start" data-oid="${oid}" data-iid="${iid}" data-st="making">🍹 Начал</button><button class="ib ib-barready" data-oid="${oid}" data-iid="${iid}" data-st="ready">🟢 Готово</button>`;}
  else if(it.status==='making'){btns=instant?`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button><button class="ib ib-undo" data-oid="${oid}" data-iid="${iid}" data-st="new">↩</button>`:`<button class="ib ib-barready" data-oid="${oid}" data-iid="${iid}" data-st="ready">🟢 Готово</button><button class="ib ib-undo" data-oid="${oid}" data-iid="${iid}" data-st="new">↩</button>`;}
  else if(it.status==='ready'){btns=`<button class="ib ib-deliver" data-oid="${oid}" data-iid="${iid}" data-action="deliver">✅ Отнёс</button><button class="ib ib-undo" data-oid="${oid}" data-iid="${iid}" data-st="making">↩</button>`;}
  btns=itemActionFeedback(orderId,it)||btns;
  return`<div class="item-row ${cls}" data-render-key="${lineRenderKey(orderId,it)}"${feedbackRowStyle(orderId,it)}><span class="item-ico">${ico}</span><span class="item-qty">${esc(it.qty)}</span><span class="item-name">${esc(displayName)}</span><div class="item-btns">${btns}</div>${feedbackNotice(orderId,it)}</div>`;
}

function queueVisitLabel(order){
  const meta=S.tablesMeta[order.date+'_'+order.table];
  if(!meta)return '';
  if((meta.sid||'default')!==(order.sid||'default'))return 'Прошлое посещение · уточните, кому отнести';
  if(meta.status!=='closed')return '';
  return meta.autoClosed?'Стол закрыт автоматически':order.settlement?.lines?.some(line=>line.price>0)?'Счёт оплачен':'Счёт закрыт';
}

// ─── ORDER CARD ───────────────────────────────────────
export function orderCard(o,isDone){
  const st=o.status;
  const allItems=(o.items||[]).filter(item=>!isBillOnlyItem(item));
  const doneC=allItems.filter(i=>i.status==='done').length;
  const readyC=allItems.filter(i=>i.status==='ready').length;
  const total=allItems.length;
  const pct=total?Math.round((doneC+readyC)/total*100):0;
  const borderCls='oc-'+(st==='making'?'partial':st)+(o.priority==='urgent'?' p-urgent':'');
  const stTag={new:`<span class="tag t-new">🕐 ожидает</span>`,making:`<span class="tag t-partial">🍹 готовится</span>`,ready:`<span class="tag t-ready">🟢 ГОТОВО!</span>`,done:`<span class="tag t-done">✓ доставлен</span>`}[st]||'';
  const pTag=o.priority==='urgent'?`<span class="tag t-urgent">🔥 СРОЧНО</span>`:'';
  const note=o.note?`<div class="order-note">💬 ${esc(o.note)}</div>`:'';
  const visitLabel=queueVisitLabel(o);
  let banner=visitLabel?`<div class="partial-banner">${visitLabel}</div>`:'';
  if(!visitLabel&&st==='ready')banner=`<div class="ready-banner"><div class="rdot"></div>Всё готово — неси на Стол ${esc(o.table)}!</div>`;
  else if(!visitLabel&&readyC>0&&st==='making')banner=`<div class="partial-banner">🟢 ${readyC} из ${total} позиц. готовы — можно частично забрать!</div>`;
  const prog=(st==='making'||st==='ready')&&total>1?`<div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div><div class="progress-label">${doneC+readyC} / ${total} готово</div>`:'';
  let itemsHtml='';
  if(!isDone&&S.role==='barman')itemsHtml=`<div class="items-list">${allItems.map(it=>barmanItemRow(o.id,it)).join('')}</div>`;
  else if(!isDone&&S.role==='admin')itemsHtml=`<div class="items-list">${allItems.map(it=>adminItemRow(o.id,it)).join('')}</div>`;
  else if(!isDone&&S.role==='waiter')itemsHtml=`<div class="items-list">${allItems.map(it=>waiterItemRow(o.id,it)).join('')}</div>`;
  else itemsHtml=`<div class="items-list">${allItems.map(it=>{const ico={new:'⬜',making:'🍹',ready:'🟢',done:'✅'}[it.status]||'⬜';return`<div class="item-row readonly${it.status==='done'?' is-done':''}"><span class="item-ico">${ico}</span><span class="item-qty">${esc(it.qty)}</span><span class="item-name">${esc(it.name)}</span></div>`;}).join('')}</div>`;
  let acts='';const oid=escAttr(o.id);
  if(isDone){if(!visitLabel&&S.role==='admin')acts+=`<button class="btn-sm bx" data-action="del" data-oid="${oid}">🗑 Удалить</button>`;}
  else{
    if(!visitLabel&&(S.role==='waiter'||S.role==='admin'))acts+=`<button class="btn-edit" data-action="edit" data-oid="${oid}">✏️ Изменить</button>`;
    if((S.role==='waiter'||S.role==='admin')&&readyC>0)acts+=`<button class="btn-sm bd" data-action="deliverall" data-oid="${oid}">✅ Отнести всё (${readyC} поз.)</button>`;
    if(!visitLabel&&S.role==='admin')acts+=` <button class="btn-sm bx" data-action="del" data-oid="${oid}">🗑</button>`;
  }
  const waitMins=isDone?0:Math.floor((Date.now()-o.createdAt)/60000);
  const waitLbl=!isDone&&o.createdAt?`<span data-created="${escAttr(o.createdAt)}" class="wait-chip${waitMins>=15?' urgent':''}">${waitMins>0?`⏱ ${waitMins} мин${waitMins>=15?' !':''}`:'⏱ &lt;1 мин'}</span>`:'';
  return`<div class="order-card ${borderCls}" data-render-key="${escAttr('order:'+o.id)}"${feedbackCardStyle('order:'+o.id,[o.id])}><div class="cnum">#${esc(o.num)}</div><div class="card-header"><div class="tnum-big"><small>СТОЛ</small>${esc(o.table)}</div><div class="tags">${pTag}${stTag}</div></div>${banner}<div class="order-time">принят в ${fmt(o.createdAt)}${waitLbl}</div>${note}${prog}${itemsHtml}${acts?`<div class="order-actions">${acts}</div>`:''}</div>`;
}

function queueItemCard(group){
  const rowRenderer=S.role==='barman'?barmanItemRow:S.role==='waiter'?waiterItemRow:adminItemRow;
  const statusLabels={new:'● Новый',making:'◐ В работе',ready:'✓ Готов',done:'✓ Выдан'};
  const summary=[group.counts.making?`${group.counts.making} в работе`:'',group.counts.new?`${group.counts.new} ${pl(group.counts.new,'новый','новых','новых')}`:'',group.counts.ready?`${group.counts.ready} готово`:'',group.counts.done?`${group.counts.done} выдано`:''].filter(Boolean).join(' • ');
  const rows=group.rows.map(({order,item})=>{
    const mins=Math.max(0,Math.floor((Date.now()-order.createdAt)/60000));
    const wait=order.createdAt?`<span class="wait-chip${mins>=15?' urgent':''}" data-created="${escAttr(order.createdAt)}">${mins?`⏱ ${mins} мин`:'⏱ &lt;1 мин'}</span>`:'';
    const visitLabel=queueVisitLabel(order);
    const note=order.note?`<div class="queue-row-note">💬 ${esc(order.note)}</div>`:'';
    return `<div class="queue-position queue-position-${escAttr(item.status)}" data-render-key="${lineRenderKey(order.id,item)}" data-order-id="${escAttr(order.id)}" data-item-id="${escAttr(item._fbKey||item.id)}">
      <div class="queue-row-meta"><span class="queue-row-status">${statusLabels[item.status]}</span><span>Заказ #${esc(order.num)}${wait}</span>${order.priority==='urgent'?'<span class="tag t-urgent">Срочно</span>':''}</div>
      ${visitLabel?`<div class="queue-row-note">${visitLabel}</div>`:''}
      ${rowRenderer(order.id,item,'Стол '+order.table)}${item.name!==group.name?`<div class="queue-row-note queue-row-variant">${esc(item.name)}</div>`:''}${note}</div>`;
  }).join('');
  return `<section class="order-card queue-item-card" data-render-key="${escAttr('group:'+group.key)}"${feedbackCardStyle('group:'+group.key,new Set(group.rows.map(({order})=>order.id)))} aria-label="${escAttr(group.name)}">
    <div class="queue-group-header"><h3>${esc(group.name)}</h3><strong class="queue-group-total">${group.total?group.total+' шт.':'Выдано'}</strong></div>
    <p class="queue-group-remaining">${group.remaining?`Приготовить: ${group.remaining}`:group.total?'Всё готово — ждёт выдачи':'Выдача подтверждена'}</p>
    <p class="queue-group-summary">${group.counts.new&&group.counts.making?'<span class="queue-new-alert">Есть новые</span> ':''}${summary}</p>
    <div class="queue-group-rows">${rows}</div></section>`;
}

// ─── QUICK TABLE BUTTONS ──────────────────────────────
export function buildQuickTableBtns(){
  const el=document.getElementById('quickTableBtns');if(!el)return;
  const TABLES=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,'PS1','PS2'];
  const current=document.getElementById('inpTable')?.value?.toUpperCase().trim();
  el.innerHTML=TABLES.map(t=>{
    const val=String(t);const isPS=val.startsWith('PS');const isActive=val===current;
    return`<button onclick="pickTable('${escAttr(val)}')" data-tval="${escAttr(val)}" class="quick-table-btn${isPS?' ps':''}${isActive?' active':''}">${esc(val)}</button>`;
  }).join('');
}

function mkFb(val,label){return`<button class="fb${S.qf===val?' active':''}" onclick="setQF('${escAttr(val)}',this)">${esc(label)}</button>`;}

// Update queue nodes in place. Replacing innerHTML on every live snapshot
// removes a button between pointer-down and click, losing the user's tap.
function nodeKey(node){
  if(node.nodeType!==1)return '#'+node.nodeType;
  return node.getAttribute('data-render-key')||node.id||[node.tagName,node.classList[0]||'',node.getAttribute('data-st')||node.getAttribute('data-action')||''].join(':');
}
function patchQueueNodes(parent,next){
  const available=new Map(),oldNodes=[...parent.childNodes],used=new Set();
  for(const node of oldNodes){const key=nodeKey(node);if(!available.has(key))available.set(key,[]);available.get(key).push(node);}
  let cursor=parent.firstChild;
  for(const fresh of [...next.childNodes]){
    const node=available.get(nodeKey(fresh))?.shift()||fresh.cloneNode(true);
    used.add(node);
    if(node.nodeType===1){
      if(node.outerHTML!==fresh.outerHTML){
        for(const attr of [...node.attributes])if(!fresh.hasAttribute(attr.name))node.removeAttribute(attr.name);
        for(const attr of [...fresh.attributes])if(node.getAttribute(attr.name)!==attr.value)node.setAttribute(attr.name,attr.value);
        patchQueueNodes(node,fresh);
      }
    }else if(node.nodeValue!==fresh.nodeValue)node.nodeValue=fresh.nodeValue;
    if(node!==cursor)parent.insertBefore(node,cursor);
    cursor=node.nextSibling;
  }
  for(const node of oldNodes)if(!used.has(node))node.remove();
}
function renderQueuePanel(element,html){
  const template=document.createElement('template');template.innerHTML=html;
  patchQueueNodes(element,template.content);
}

// ─── RENDER ALL ───────────────────────────────────────
export function renderAll(){
  if(!S.role)return;
  S.orders.forEach(o=>{if(Array.isArray(o.items))o.status=aggStatus(o.items);});
  const active=S.orders.filter(o=>o.status!=='done');
  const hasFeedback=o=>S.pendingItemActions.has(o.id);
  // The established order view keeps its original counters and filters.
  // The item view counts only orders that its derived groups can display.
  const visibleActive=S.queueView==='items'?active.filter(o=>isQueueOrderActive(o,S.tablesMeta)):active;
  const done=S.orders.filter(o=>o.status==='done');
  const hasReady=S.orders.filter(o=>o.status!=='done'&&o.items&&o.items.some(i=>i.status==='ready'));
  active.sort((a,b)=>{if(a.priority==='urgent'&&b.priority!=='urgent')return-1;if(b.priority==='urgent'&&a.priority!=='urgent')return 1;return a.createdAt-b.createdAt;});
  let inProgress=0,readyCnt=0,newCnt=0;
  const counterOrders=S.queueView==='items'?visibleActive:S.orders;
  counterOrders.forEach(o=>{if(o.status==='new')newCnt++;o.items&&o.items.forEach(it=>{if(it.status==='making')inProgress++;if(it.status==='ready')readyCnt++;});});
  const today=todayStr();
  const todayOrders=S.orders.filter(o=>o.date===today&&o.table!=null&&o.table!==''&&o.table!=='undefined');
  const openTablesSet=new Set();
  const closedTablesSet=new Set();
  todayOrders.forEach(o=>{
    const meta=getTMeta(today,o.table);
    const sid=o.sid||'default';
    const isCurrent=meta.sid===sid||(!meta.sid&&sid==='default');
    if(isCurrent&&meta.status==='closed')closedTablesSet.add(String(o.table));
    else if(isCurrent&&meta.status!=='closed')openTablesSet.add(String(o.table));
  });
  setBadge('bQ',visibleActive.length);setBadge('bR',hasReady.length);setBadge('bT',openTablesSet.size);
  setBadge('bD',closedTablesSet.size);
  setEl('sN',visibleActive.length);setEl('sNew',newCnt);setEl('sP',inProgress);setEl('sR',readyCnt);
  if(S.activeTab==='queue'){
    const tables=[...new Set(visibleActive.filter(o=>o.table!=null&&o.table!==''&&o.table!=='undefined').map(o=>String(o.table)))].sort((a,b)=>{const an=parseInt(a),bn=parseInt(b);if(!isNaN(an)&&!isNaN(bn))return an-bn;if(!isNaN(an))return-1;if(!isNaN(bn))return 1;return a.localeCompare(b);});
    const qfEl=document.getElementById('qFilters');
    if(qfEl)qfEl.innerHTML=mkFb('all','Все')+mkFb('new','🆕 Новые')+mkFb('making','🍹 В работе')+mkFb('ready','🟢 Готово')+tables.map(t=>mkFb('t'+t,'Стол '+t)).join('');
    const ql=document.getElementById('qList');
    document.querySelectorAll('[data-queue-view]').forEach(button=>{const selected=button.dataset.queueView===S.queueView;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected));});
    document.getElementById('queueItemsHint')?.classList.toggle('hidden',S.queueView!=='items');
    if(ql)ql.classList.toggle('queue-items-view',S.queueView==='items');
    if(ql&&S.queueView==='items'){
      const groups=groupQueueItems(S.orders,S.tablesMeta,S.BUILTIN_MENU_LIVE.length?S.BUILTIN_MENU_LIVE:BUILTIN_MENU,S.qf,S.pendingItemActions);
      renderQueuePanel(ql,groups.length?groups.map(queueItemCard).join(''):empty('📭','Нет позиций в очереди'));
    }else if(ql){
      let list=S.orders.filter(o=>o.status!=='done'||hasFeedback(o)).sort((a,b)=>{if(a.priority==='urgent'&&b.priority!=='urgent')return -1;if(b.priority==='urgent'&&a.priority!=='urgent')return 1;return a.createdAt-b.createdAt;});
      if(['new','making','ready'].includes(S.qf))list=list.filter(o=>o.status===S.qf||[...(S.pendingItemActions.get(o.id)?.values()||[])].some(action=>action.orderStatus===S.qf));
      if(S.qf.startsWith('t'))list=list.filter(o=>String(o.table)===S.qf.slice(1));
      renderQueuePanel(ql,list.length?list.map(o=>orderCard(o,false)).join(''):empty('📭','Нет заказов в очереди'));
    }
  }
  const rl=document.getElementById('rList');
  if(rl&&S.activeTab==='ready'){const rs=S.orders.filter(o=>hasReady.includes(o)||[...(S.pendingItemActions.get(o.id)?.values()||[])].some(action=>action.fromStatus==='ready')).sort((a,b)=>a.createdAt-b.createdAt);renderQueuePanel(rl,rs.length?rs.map(o=>orderCard(o,false)).join(''):empty('⏳','Нет готовых позиций'));}
  if(S.activeTab==='tables')renderTables();
  if(S.activeTab==='done')renderClosed();
  if(S.activeTab==='stats')renderStats();
  if(document.getElementById('quickTableBtns'))buildQuickTableBtns();
}

// ─── STATS ───────────────────────────────────────────
let statsRenderedDay='';
function statsRevenue(date,orders){
  const menu=S.BUILTIN_MENU_LIVE.length?S.BUILTIN_MENU_LIVE:BUILTIN_MENU;
  const knownPrices=new Set(menu.flatMap(cat=>(cat.items||[]).filter(it=>it.price!=null&&Number.isFinite(Number(it.price))&&Number(it.price)>=0).map(it=>itemKey(it.name))));
  let kopecks=0,estimated=false,missing=0;
  for(const order of orders){
    if(order.date!==date)continue;
    for(const item of settledLines(order)||order.items||[]){
      const qty=Number(item.qty);if(!Number.isFinite(qty)||qty<=0)continue;
      if(/^(?:\d+\s+)?круж(?:ка|ки|ек)$/i.test(String(item.name||'').trim()))continue;
      let price;
      if(item.price!=null&&item.price!=='')price=Number(item.price);
      else if(knownPrices.has(itemKey(item.name))){price=Number(getItemPrice(item.name));estimated=true;}
      if(!Number.isFinite(price)||price<0){missing++;continue;}
      // Keep each line's original price; identical names can have different prices.
      kopecks+=Math.round(price*100)*qty;
    }
  }
  return{amount:new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:kopecks%100?2:0,maximumFractionDigits:2}).format(kopecks/100),estimated,missing};
}
function statsRevenueSummary(revenue,caption){
  return `<div class="stats-revenue-amount">${esc(revenue.amount)}</div>
    <p class="stats-revenue-caption">${esc(caption)}</p>
    ${revenue.estimated?'<p class="stats-revenue-note">Часть суммы рассчитана по текущим ценам меню</p>':''}
    ${revenue.missing?`<p class="stats-revenue-note">Без цены: ${revenue.missing} позиц. — сумма неполная</p>`:''}`;
}
function statsProducts(orders){
  const map=Object.create(null);
  orders.forEach(o=>(o.items||[]).forEach(it=>{
    const name=String(it.name||'').trim(),key=name.toLowerCase(),qty=Number(it.qty)||0;
    // Cups are serving instructions, including historic guest cup rows.
    if(!key||qty<=0||/^(?:\d+\s+)?круж(?:ка|ки|ек)$/i.test(key))return;
    if(!map[key])map[key]={name,count:0};
    map[key].count+=qty;
  }));
  return Object.values(map).sort((a,b)=>b.count-a.count);
}
function statsProductRows(products){
  return products.length?products.map((p,i)=>`<div class="stats-pop-row"><div class="stats-pop-name"><span class="stats-pop-rank">${i+1}</span><span>${esc(p.name)}</span></div><span class="stats-pop-count">${esc(p.count)}</span></div>`).join(''):'<div class="stats-empty">Нет данных</div>';
}
function statsDayDetails(date,history){
  const orders=history.filter(o=>o.date===date).sort((a,b)=>a.createdAt-b.createdAt);
  const products=statsProducts(orders),done=orders.filter(o=>o.status==='done').length;
  const labels={new:'Новый',making:'В работе',ready:'Готов',done:'Выдан'};
  return `<section class="stats-card stats-day-details" aria-label="Подробности дня">
    <div class="stats-day-heading"><div class="stats-card-title">${esc(dateLbl(date))}</div><button type="button" data-stats-date="" class="btn-sm">Скрыть</button></div>
    <div class="stats-day-revenue" role="group" aria-label="Выручка за выбранный день"><div class="stats-day-subtitle">ВЫРУЧКА ЗА ДЕНЬ</div>${statsRevenueSummary(statsRevenue(date,orders),'Все заказы за этот день, включая неоплаченные')}</div>
    <div class="stats-day-summary">Заказов: <b>${orders.length}</b> · Столов: <b>${new Set(orders.map(o=>String(o.table))).size}</b><br>Выдано: <b>${done}</b> · В очереди: <b>${orders.length-done}</b></div>
    <div class="stats-day-subtitle">ПОЗИЦИИ ЗА ДЕНЬ</div>${statsProductRows(products)}
    ${orders.length?`<div class="stats-day-subtitle">ЗАКАЗЫ</div>${orders.map(o=>`<div class="stats-day-order"><div><b>Стол ${esc(o.table)} · #${esc(o.num??'—')}</b><span>${fmt(o.createdAt)} · ${esc(labels[o.status]||o.status)}</span></div><p>${(o.items||[]).map(it=>`${esc(it.name)} ×${esc(it.qty)}`).join(', ')}</p></div>`).join('')}`:''}
  </section>`;
}
let archiveDate='',archiveOrders=[],archiveStatus='',stopArchive=null;
export function stopStatsArchive(){
  stopArchive?.();stopArchive=null;archiveDate='';archiveOrders=[];archiveStatus='';
}
function watchStatsDate(date){
  if(date===archiveDate)return;
  stopStatsArchive();
  if(!date)return;
  archiveDate=date;
  archiveStatus='Загружаем заказы за выбранный день…';
  stopArchive=onValue(query(ref(db,'orders'),orderByChild('date'),equalTo(date)),snapshot=>{
    if(archiveDate!==date)return;
    archiveOrders=Object.entries(snapshot.val()||{}).filter(([,o])=>o?.table&&o.table!=='undefined').map(([id,o])=>normalizeOrder({...o,id}));
    archiveStatus='';renderStats();
  },()=>{
    if(archiveDate!==date)return;
    archiveStatus='Не удалось загрузить день. Откройте дату повторно.';renderStats();
  });
}
export function renderStats(){
  const el=document.getElementById('statsContent');if(!el)return;
  const today=todayStr();
  statsRenderedDay=today;
  watchStatsDate(S.statsDate&&S.statsDate<S.ordersCutoff?S.statsDate:'');
  const history=S.orders;
  const revenue=statsRevenue(today,history);
  const todayOrders=history.filter(o=>o.date===today);
  const todayDone=todayOrders.filter(o=>o.status==='done');
  const days=[7,14,30].includes(S.statsDays)?S.statsDays:30;
  const since=shiftDS(today,1-days);
  const popular=statsProducts(history.filter(o=>{
    const date=o.date||new Date(Number(o.createdAt)).toLocaleDateString('en-CA');
    return date>=since&&date<=today;
  })).slice(0,10);
  const dayStats={};
  for(let i=6;i>=0;i--){const d=shiftDS(today,-i);dayStats[d]={date:d,orders:0,tables:new Set()};}
  history.forEach(o=>{if(dayStats[o.date]){dayStats[o.date].orders++;dayStats[o.date].tables.add(o.table);}});
  const maxOrders=Math.max(...Object.values(dayStats).map(d=>d.orders),1);
  el.innerHTML=`<div class="stats-layout">
    <section class="stats-card stats-revenue" aria-label="Выручка за сегодня">
      <div class="stats-card-title">ВЫРУЧКА ЗА СЕГОДНЯ</div>
      ${statsRevenueSummary(revenue,'Все заказы за сегодня, включая неоплаченные')}
    </section>
    <div class="stats-cards">
      <div class="sc"><span class="n">${todayOrders.length}</span><span>заказов сегодня</span></div>
      <div class="sc"><span class="n g">${todayDone.length}</span><span>выполнено</span></div>
      <div class="sc"><span class="n b">${new Set(todayOrders.map(o=>o.table)).size}</span><span>столов</span></div>
    </div>
    <div class="stats-card">
      <div class="stats-card-title">📅 ЗАКАЗЫ ЗА 7 ДНЕЙ</div>
      <div class="stats-chart">${Object.values(dayStats).map(d=>{const h=d.orders?Math.max(8,Math.round(d.orders/maxOrders*70)):2;const isToday=d.date===today;const lbl=d.date.slice(8);return`<button type="button" data-stats-date="${d.date}" aria-label="${escAttr(dateLbl(d.date))}: ${d.orders} ${pl(d.orders,'заказ','заказа','заказов')}" aria-pressed="${S.statsDate===d.date}" class="stats-bar-col${isToday?' today':''}${S.statsDate===d.date?' selected':''}"><span class="stats-bar-count">${d.orders||''}</span><span class="stats-bar-line" style="height:${h}px"></span><span class="stats-bar-label">${lbl}</span></button>`;}).join('')}</div>
      <p class="stats-chart-hint">Нажмите на день, чтобы увидеть подробности</p>
      <label class="stats-date-picker">Другой день <input type="date" id="statsDatePicker" aria-label="Дата выручки" max="${today}" value="${escAttr(S.statsDate||'')}"></label>
    </div>
    ${/^\d{4}-\d{2}-\d{2}$/.test(S.statsDate||'')&&S.statsDate<=today?(archiveStatus?`<p role="status">${archiveStatus}</p>`:statsDayDetails(S.statsDate,archiveDate?archiveOrders:history)):''}
    <div class="stats-card">
      <div class="stats-card-title">🏆 ТОП ПОЗИЦИЙ (${days} дней)</div>
      <div class="stats-periods" role="group" aria-label="Период топа позиций">${[7,14,30].map(n=>`<button type="button" data-stats-days="${n}" aria-pressed="${days===n}" class="${days===n?'selected':''}">${n===30?'Месяц':n+' дней'}</button>`).join('')}</div>
      ${statsProductRows(popular)}
    </div>
  </div>`;
}

// ─── POLL ─────────────────────────────────────────────
export function startPoll(){
  setInterval(()=>{const el=document.getElementById('hTime');if(el)el.textContent=new Date().toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'});if(S.activeTab==='stats'&&statsRenderedDay!==todayStr())renderStats();},1000);
  setInterval(()=>{document.querySelectorAll('[data-created]').forEach(el=>{const created=parseInt(el.dataset.created);if(!created)return;const mins=Math.floor((Date.now()-created)/60000);const urgent=mins>=15;el.textContent=mins>0?`⏱ ${mins} мин${urgent?' !':''}`:'';el.classList.toggle('urgent',urgent);});},60000);
}
