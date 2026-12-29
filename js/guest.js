import{isBillOnlyItem,isHookahCategory}from'./bill-only-items.js';
import{initializeApp}from'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import{getDatabase,ref,onValue,push,update,get,increment,runTransaction,forceLongPolling,goOffline,goOnline}from'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';
import{initializeAuth,indexedDBLocalPersistence,browserLocalPersistence,browserSessionPersistence,signInAnonymously}from'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const BAR_NAME='Кальянная 1708';
// Optional fonts must not delay the guest menu or Firebase module startup.
const guestFonts=document.getElementById('guestFonts');
if(guestFonts){if(guestFonts.sheet)guestFonts.media='all';else guestFonts.addEventListener('load',()=>{guestFonts.media='all';},{once:true});}
const fbApp=initializeApp({
  apiKey:'AIzaSyAdPAuuu7TRsJfI9jxyYkdscPvPObm-6h8',
  authDomain:'project-3061022303410047846.firebaseapp.com',
  databaseURL:'https://project-3061022303410047846-default-rtdb.firebaseio.com',
  projectId:'project-3061022303410047846',
  storageBucket:'project-3061022303410047846.firebasestorage.app',
  messagingSenderId:'21905205682',
  appId:'1:21905205682:web:c2d6935c9b9848a7291cab'
});
const bootParams=new URLSearchParams(location.search);
const transportKey='bar_guest_https_until';
const transport=bootParams.get('connection');
let preferHttps=false;
try{
  preferHttps=Number(localStorage.getItem(transportKey))>Date.now();
  // Consume the hint once. Only a successful connection can renew it.
  localStorage.removeItem(transportKey);
}catch{}
let useHttps=transport==='https'||(!transport&&preferHttps);
const loading=document.getElementById('screen-loading');
if(useHttps)loading.dataset.transport='https';
if(useHttps)forceLongPolling();
const db=getDatabase(fbApp);
// Anonymous guests use the existing session stores without a popup sign-in iframe.
const auth=initializeAuth(fbApp,{persistence:[indexedDBLocalPersistence,browserLocalPersistence,browserSessionPersistence]});

;(()=>{let _lt=0,_lx=0,_ly=0;document.addEventListener('touchend',e=>{const t=Date.now();const tc=e.changedTouches[0];const tag=e.target.tagName.toLowerCase();const skip=tag==='button'||tag==='input'||tag==='select'||tag==='textarea'||e.target.closest('button,[data-action]');const dx=tc.clientX-_lx,dy=tc.clientY-_ly;if(!skip&&t-_lt<300&&Math.sqrt(dx*dx+dy*dy)<20)e.preventDefault();_lt=t;_lx=tc.clientX;_ly=tc.clientY;},{passive:false});})();
let tableNum=null, token=null, sessionId=null,sessionDate=null;
let menuData=[]; // [{cat, items:[{name,price,stock?,group?}]}]
let cart={};     // {key: {name,price,qty,addons:{},option:null}}
let activeCat=0;
let openGroups=new Set();
let guestCups=0;
let connected=false,appReady=false,recoveryBusy=false,pendingMemory=null;
let everConnected=false,startupFinished=false;
let offlineNoticeTimer=null,startupFallbackTimer=null;
const PENDING_ORDER_KEY='bar_guest_pending_order';
const G_TEA_ADDONS=['Чабрец','Лимон','Мята'];
const G_ADDON_PRICE=50;
function isLeafTeaCat(cat){return cat?.cat?.toLowerCase().includes('лист');}
function isTeaCat(cat){return cat?.cat?.toLowerCase().includes('чай');}
function baseItemName(name){return String(name||'').replace(/\s+[—–-]\s+.+$/,'').replace(/\s+\+\s+.+$/,'').trim();}
function itemKey(name){return baseItemName(name).toLowerCase();}
function parseOption(opt){
  const text=String(opt||'').trim();
  const m=text.match(/^(.+?)\s*(?:\+|=|:)\s*(\d+)\s*₽?$/);
  return m?{label:m[1].trim(),price:Number(m[2])||0}:{label:text,price:0};
}
function addonPrice(item){
  return Object.values(item.addons||{}).filter(Boolean).length*G_ADDON_PRICE;
}
function optionPrice(item){
  return item.option?parseOption(item.option).price:0;
}
function unitPrice(item){
  return(Number(item.price)||0)+addonPrice(item)+optionPrice(item);
}
let flashTmr=null;

function readPendingOrder(){
  if(pendingMemory)return pendingMemory;
  try{pendingMemory=JSON.parse(localStorage.getItem(PENDING_ORDER_KEY)||'null');}catch{}
  return pendingMemory;
}
function savePendingOrder(pending){
  pendingMemory=pending;
  try{localStorage.setItem(PENDING_ORDER_KEY,JSON.stringify(pending));}catch{}
}
function clearPendingOrder(){pendingMemory=null;try{localStorage.removeItem(PENDING_ORDER_KEY);}catch{}}
function setSendStatus(message,tone='error'){
  const box=document.getElementById('conflictBox');if(!box)return;
  const el=document.createElement('div');el.className='conflict-box';el.textContent=message;
  if(tone==='pending'){el.style.background='rgba(212,168,67,.12)';el.style.borderColor='rgba(212,168,67,.45)';el.style.color='var(--gold)';}
  box.replaceChildren(el);
}
function resetPlaceButton(disabled=false,label='ОТПРАВИТЬ ЗАКАЗ'){
  const btn=document.getElementById('placeBtn');if(!btn)return;
  btn.dataset.locked=String(disabled);
  btn.disabled=disabled||!Object.values(cart).some(line=>line.qty>0);
  btn.textContent=label;
}
function restorePendingCart(pending){
  cart=pending.cart&&typeof pending.cart==='object'?pending.cart:{};guestCups=Number(pending.guestCups)||0;
  const note=document.getElementById('orderNote');if(note)note.value=pending.note||'';
  updateCartBar();renderMenu();renderCartScreen();
}
function showAcceptedOrder(pending){
  clearPendingOrder();
  document.getElementById('confirmInfo').textContent=`Заказ #${pending.orderNum} · Стол ${pending.table} · ${fmt(pending.total)}`;
  cart={};guestCups=0;document.getElementById('orderNote').value='';
  updateCartBar();resetPlaceButton();go('screen-confirm');
}
async function recoverPendingOrder(){
  const pending=readPendingOrder();
  if(!appReady||recoveryBusy||!pending||pending.table!==tableNum||pending.token!==token)return null;
  recoveryBusy=true;
  try{
    if(!connected)throw new Error('offline');
    const receipt=await get(ref(db,`guestReceipts/${auth.currentUser.uid}/${pending.orderId}`));
    if(receipt.exists()){showAcceptedOrder(pending);return'accepted';}
    if((pending.sid&&pending.sid!==sessionId)||(pending.date&&pending.date!==sessionDate)){
      clearPendingOrder();flash('Предыдущий визит завершён. Можно оформить новый заказ.');return'expired';
    }
    pending.retryable=true;savePendingOrder(pending);restorePendingCart(pending);openCart();
    setSendStatus('Заказ не был принят. Корзина восстановлена — нажмите «Повторить отправку».');
    resetPlaceButton(false,'ПОВТОРИТЬ ОТПРАВКУ');return'missing';
  }catch(e){
    console.error('pending order recovery',e);restorePendingCart(pending);openCart();
    setSendStatus('Не удалось проверить заказ. Не отправляйте его повторно и дождитесь восстановления связи.');
    resetPlaceButton(true,'ПРОВЕРЯЕМ ЗАКАЗ');return'unknown';
  }finally{recoveryBusy=false;}
}

// ─── BOOT ───────────────────────────────────────────
(async()=>{
  tableNum=bootParams.get('table'); token=bootParams.get('token');
  if(!tableNum||!token){showInvalid();return;}
  setConn(null);
  try{await signInAnonymously(auth);}catch(e){console.error(e);showInvalid('unavailable');return;}
  onValue(ref(db,'.info/connected'),snap=>{
    const wasConnected=connected;
    connected=snap.val()===true;setConn(connected);
    if(connected&&!wasConnected&&appReady&&readPendingOrder())setTimeout(()=>recoverPendingOrder(),0);
  });
  // Some mobile networks stall WebSockets until the SDK's 30 s health timeout.
  // Reconnect only while access reads are pending, never during a table write.
  if(!useHttps)startupFallbackTimer=setTimeout(()=>{
    if(connected||startupFinished||navigator.onLine===false)return;
    useHttps=true;
    loading.dataset.transport='https';
    goOffline(db);forceLongPolling();goOnline(db);
  },2000);
  const today=todayStr();
  sessionDate=today;
  const metaKey=today+'_'+tableNum;
  try{
    // These reads are independent; avoid four round trips in series on LTE.
    // The first stock snapshot is also the initial menu. Buffer updates until
    // QR access has been verified, including while joining a new visit.
    let latestMenu,menuError;
    const menuReady=new Promise((resolve,reject)=>{
      onValue(ref(db,'menu2'),snap=>{
        latestMenu=snap.val();
        if(appReady)loadMenu(latestMenu,true);
        resolve();
      },error=>{
        menuError=error;
        if(appReady)showInvalid('unavailable');
        reject(error);
      });
    });
    const [settingsSnap,tokenSnap,metaSnap]=await Promise.all([
      get(ref(db,'quiz_tokens/_settings')),get(ref(db,'quiz_tokens/'+token)),
      get(ref(db,'tables/'+metaKey)),menuReady
    ]);
    clearTimeout(startupFallbackTimer);
    const settings=settingsSnap.val();
    if(settings&&settings.enabled!==true){showInvalid('disabled');return;}
    const qt=tokenSnap.val();
    const printed=qt&&String(qt.table)===String(tableNum);
    // Permanent codes fail closed if their event switch is missing.
    if(qt?.permanent===true&&settings?.enabled!==true){showInvalid('disabled');return;}
    let meta=metaSnap.val();
    if(!meta){
      if(!printed){showInvalid();return;}
      const openedAt=Date.now(),newSid=crypto.randomUUID?.()||push(ref(db,'tables')).key;
      // Simultaneous scans join one visit, never replace each other's session.
      const opened=await runTransaction(ref(db,'tables/'+metaKey),current=>current?undefined:{status:'open',openedAt,date:today,tNum:tableNum,token,sid:newSid,autoOpened:true},{applyLocally:false});
      meta=opened.snapshot.val();
    }
    if(!meta){showInvalid();return;}
    if(meta.status==='closed'){showInvalid('closed');return;}
    if(meta.token!==token&&!printed){showInvalid();return;}
    sessionId=meta.sid||'default';
    if(menuError)throw menuError;
    loadMenu(latestMenu);
    showApp();
    appReady=true;
    if(useHttps)try{localStorage.setItem(transportKey,String(Date.now()+30*60*1000));}catch{}
    onValue(ref(db,'quiz_tokens/_settings'),snap=>{
      const mode=snap.val();
      if((mode&&mode.enabled!==true)||(qt?.permanent===true&&mode?.enabled!==true))showInvalid('disabled');
    },()=>showInvalid('unavailable'));
    // Watch table status
    onValue(ref(db,'tables/'+metaKey),snap=>{
      const m=snap.val();
      if(!m||m.status==='closed'||(m.sid||'default')!==sessionId)showInvalid('closed');
    });
    await recoverPendingOrder();
  }catch(e){console.error(e);showInvalid('unavailable');}
})();

// ─── MENU LOAD ───────────────────────────────────────
function loadMenu(raw,keepCategory=false){
  menuData=[];
  if(raw){
    const cats=Array.isArray(raw)?raw:Object.values(raw);
    menuData=cats.map(c=>({...c,items:Array.isArray(c.items)?c.items:Object.values(c.items||{})}));
  }
  if(!keepCategory||!menuData[activeCat])activeCat=0;
  renderTabs();
  renderMenu();
}

// ─── STOCK HELPERS ───────────────────────────────────
function getStock(item){
  if(item.stock===undefined||item.stock===null||item.stock==='')return null;
  return Math.max(0,parseInt(item.stock)||0);
}
function stockClass(item){
  const s=getStock(item);
  if(s===null)return'';
  if(s===0)return'stock-out';
  if(s<=3)return'stock-low';
  return'stock-ok';
}
function stockText(item){
  const s=getStock(item);
  if(s===null)return'';
  if(s===0)return'Нет в наличии';
  return'Осталось: '+s+' шт.';
}
function stockTargets(entries){
  const byPath=new Map();
  for(const[,ci]of entries){
    const oName=itemKey(ci.name);
    for(let ci2=0;ci2<menuData.length;ci2++){
      const catItems=menuData[ci2].items||[];
      for(let ii=0;ii<catItems.length;ii++){
        if(itemKey(catItems[ii].name)===oName&&getStock(catItems[ii])!==null){
          const path=`menu2/${ci2}/items/${ii}/stock`,existing=byPath.get(path);
          if(existing)existing.qty+=ci.qty;
          else byPath.set(path,{path,item:catItems[ii],qty:ci.qty,name:ci.name});
        }
      }
    }
  }
  return [...byPath.values()];
}
function isOut(item){const s=getStock(item);return s!==null&&s===0;}
function canAdd(item,key){
  const s=getStock(item);
  if(s===null)return true;
  return s-(cart[key]?.qty||0)>0;
}
function iKey(item){return item.id||item.name.trim().toLowerCase().replace(/\s+/g,'_');}
const isGuestItem=item=>item?.name&&!isBillOnlyItem(item);
const guestItems=category=>isHookahCategory(category)?[]:(category?.items||[]).filter(isGuestItem);
function findItem(key){
  for(const cat of menuData)for(const it of guestItems(cat))if(iKey(it)===key)return it;
  return null;
}
function hasTeaInCart(){
  return menuData.some(cat=>isTeaCat(cat)&&(cat.items||[]).some(item=>(cart[iKey(item)]?.qty||0)>0));
}
function normalizeGuestCups(){if(!hasTeaInCart())guestCups=0;}

// ─── RENDER TABS ────────────────────────────────────
function renderTabs(){
  const el=document.getElementById('catTabs');
  if(!guestItems(menuData[activeCat]).length)activeCat=menuData.findIndex(category=>guestItems(category).length);
  el.innerHTML=menuData.map((c,i)=>guestItems(c).length?
    `<div class="cat-tab${i===activeCat?' active':''}" data-action="setCat" data-index="${i}">${esc(c.cat)}</div>`:''
  ).join('')+'<div style="width:8px;flex-shrink:0"></div>';
}

// ─── RENDER MENU ────────────────────────────────────
function renderMenu(){
  const el=document.getElementById('menuList');
  const cat=menuData[activeCat];
  const items=guestItems(cat);
  if(!items.length){
    el.innerHTML=`<div style="text-align:center;padding:48px 20px;color:var(--muted);">Позиции скоро появятся</div>`;
    return;
  }
  const html=[];
  const doneGroups=new Set();
  html.push(`<div class="section-label">${esc(cat.cat)}</div>`);
  items.forEach(item=>{
    if(item.group){
      if(doneGroups.has(item.group))return;
      doneGroups.add(item.group);
      const groupItems=items.filter(i=>i.group===item.group);
      html.push(renderGroup(item.group,groupItems,cat));
    } else {
      html.push(renderItem(item,cat));
    }
  });
  // Кружки для чайных категорий
  const isTea=isTeaCat(cat);
  const anyTeaSelected=isTea&&items.some(i=>(cart[iKey(i)]?.qty||0)>0);
  if(anyTeaSelected){
    html.push(`<div style="display:flex;align-items:center;gap:12px;padding:14px 16px;background:rgba(245,166,35,.1);border-top:2px solid rgba(245,166,35,.35);border-radius:0 0 12px 12px;margin-top:4px;">
      <div style="flex:1;"><div style="font-family:'Bebas Neue',sans-serif;font-size:15px;letter-spacing:1px;color:#f5a623;">☕ КРУЖКИ НА СТОЛ</div><div style="font-size:11px;color:#888;margin-top:1px;">сколько кружек принести</div></div>
      <div data-action="adjustCups" data-delta="-1" style="width:38px;height:38px;min-width:38px;border-radius:50%;border:1.5px solid #444;color:#ccc;font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;">−</div>
      <span style="font-size:26px;font-weight:700;font-family:'Bebas Neue',sans-serif;min-width:28px;text-align:center;color:#f5a623;">${guestCups}</span>
      <div data-action="adjustCups" data-delta="1" style="width:38px;height:38px;min-width:38px;border-radius:50%;border:1.5px solid #f5a623;color:#f5a623;font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;">+</div>
    </div>`);
  }
  el.innerHTML=html.join('');
}

function renderItem(item,cat){
  const key=iKey(item);
  const qty=cart[key]?.qty||0;
  const out=isOut(item);
  const sText=stockText(item);
  const sCls=stockClass(item);
  const more=canAdd(item,key);
  const stockHtml=sText?`<span class="stock-label ${sCls}">${sText}</span>`:'';
  let btn;
  if(out) btn=`<span class="badge-out">Нет</span>`;
  else if(qty===0) btn=`<div class="add-btn" data-action="addItem" data-key="${escAttr(key)}">+</div>`;
  else btn=`<div class="qty-wrap">
    <div class="qty-btn" data-action="remItem" data-key="${escAttr(key)}">−</div>
    <div class="qty-num">${qty}</div>
    <div class="qty-btn${more?'':' dis'}" data-action="addItem" data-key="${escAttr(key)}">+</div>
  </div>`;
  const addons=cart[key]?.addons||{};
  const addonHtml=qty>0&&isLeafTeaCat(cat)?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">${G_TEA_ADDONS.map(a=>{const sel=addons[a];return`<div data-action="toggleAddon" data-key="${escAttr(key)}" data-addon="${escAttr(a)}" style="padding:4px 10px;border-radius:16px;font-size:12px;cursor:pointer;background:${sel?'#f5a623':'rgba(255,255,255,.07)'};color:${sel?'#000':'#888'};border:1px solid ${sel?'#f5a623':'rgba(255,255,255,.15)'};">${esc(a)} <span style="font-size:11px;">+50₽</span></div>`;}).join('')}</div>`:'';
  const selOpt=cart[key]?.option||null;
  const optHtml=qty>0&&item.options?.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">${item.options.map(opt=>{const sel=selOpt===opt;const parsed=parseOption(opt);return`<div data-action="selectOption" data-key="${escAttr(key)}" data-option="${escAttr(opt)}" style="padding:4px 10px;border-radius:16px;font-size:12px;cursor:pointer;background:${sel?'#4caf50':'rgba(255,255,255,.07)'};color:${sel?'#000':'#888'};border:1px solid ${sel?'#4caf50':'rgba(255,255,255,.15)'};">${esc(parsed.label)}${parsed.price?` <span style="font-size:11px;">+${parsed.price}₽</span>`:''}</div>`;}).join('')}</div>`:'';
  return`<div class="menu-item${out?' unavail':''}">
    <div class="item-info">
      <div class="item-name">${esc(item.name)}</div>
      ${item.desc?`<div class="item-desc">${esc(item.desc)}</div>`:''}
      <div class="item-meta">
        <span class="item-price">${fmt(item.price||0)}</span>
        ${stockHtml}
      </div>
      ${addonHtml}${optHtml}
    </div>
    <div class="item-btn">${btn}</div>
  </div>`;
}

function renderGroup(groupName,groupItems,cat){
  const isOpen=openGroups.has(groupName);
  const cartTotal=groupItems.reduce((s,i)=>s+(cart[iKey(i)]?.qty||0),0);
  const allOut=groupItems.every(i=>isOut(i));
  const sub=allOut?'Нет в наличии':cartTotal>0?`Выбрано: ${cartTotal}`:`${groupItems.length} вкусов`;
  const innerHtml=groupItems.map(item=>{
    const key=iKey(item);
    const qty=cart[key]?.qty||0;
    const out=isOut(item);
    const sText=stockText(item);
    const sCls=stockClass(item);
    const more=canAdd(item,key);
    const stockHtml=sText?`<span class="group-item-stock ${sCls}">${sText}</span>`:'';
    let btn;
    if(out) btn=`<span class="badge-out">Нет</span>`;
    else if(qty===0) btn=`<div class="add-btn" style="width:36px;height:36px;min-width:40px;min-height:40px;font-size:18px;" data-action="addItem" data-key="${escAttr(key)}">+</div>`;
    else btn=`<div class="qty-wrap">
      <div class="qty-btn" style="width:36px;height:36px;min-width:40px;min-height:40px;" data-action="remItem" data-key="${escAttr(key)}">−</div>
      <div class="qty-num">${qty}</div>
      <div class="qty-btn${more?'':' dis'}" style="width:36px;height:36px;min-width:40px;min-height:40px;" data-action="addItem" data-key="${escAttr(key)}">+</div>
    </div>`;
    return`<div class="group-item${out?' unavail':''}">
      <div class="group-item-name">${esc(item.name)}</div>
      ${stockHtml}
      <div class="group-item-price">${fmt(item.price||0)}</div>
      ${btn}
    </div>`;
  }).join('');
  return`<div class="group-hdr" data-action="toggleGroup" data-group="${escAttr(groupName)}">
    <div class="group-info">
      <div class="group-name">${esc(groupName)}</div>
      <div class="group-sub">${sub}</div>
    </div>
    <span class="group-arrow${isOpen?' open':''}">▼</span>
  </div>
  <div class="group-body${isOpen?' open':''}">
    ${innerHtml}
  </div>`;
}

// ─── CART ACTIONS ────────────────────────────────────
function addItem(key){
  const item=findItem(key);if(!item)return;
  if(!canAdd(item,key)){flash('Больше нет в наличии',true);return;}
  const hadTea=hasTeaInCart();
  if(!cart[key])cart[key]={name:item.name,price:item.price||0,qty:0,addons:{},option:null};
  cart[key].qty++;
  const cat=menuData[activeCat];
  if(isTeaCat(cat)&&!hadTea&&guestCups===0)guestCups=1;
  updateCartBar();renderMenu();
}
function remItem(key){
  if(!cart[key])return;
  cart[key].qty--;
  if(cart[key].qty<=0)delete cart[key];
  normalizeGuestCups();
  updateCartBar();renderMenu();
}
function toggleAddon(key,addon){
  if(!cart[key])return;
  if(!cart[key].addons)cart[key].addons={};
  cart[key].addons[addon]=!cart[key].addons[addon];
  renderMenu();
}
function selectOption(key,val){
  if(!cart[key])return;
  cart[key].option=cart[key].option===val?null:val;
  renderMenu();
}
function adjustCups(delta){
  if(!hasTeaInCart()){guestCups=0;return;}
  guestCups=Math.min(50,Math.max(0,guestCups+delta));
  renderMenu();
  if(document.getElementById('screen-cart').classList.contains('active'))renderCartScreen();
}
function cQty(key,delta){
  if(!cart[key])return;
  const item=findItem(key);
  if(delta>0&&item&&!canAdd(item,key)){flash('Больше нет в наличии',true);return;}
  cart[key].qty+=delta;
  if(cart[key].qty<=0)delete cart[key];
  normalizeGuestCups();
  renderCartScreen();updateCartBar();
}
function toggleGroup(g){
  if(openGroups.has(g))openGroups.delete(g);else openGroups.add(g);
  renderMenu();
}
function setCat(i){activeCat=i;renderTabs();renderMenu();document.getElementById('menuList').scrollTop=0;}

function updateCartBar(){
  const entries=Object.values(cart).filter(x=>x.qty>0);
  const total=entries.reduce((s,i)=>s+unitPrice(i)*i.qty,0);
  const count=entries.reduce((s,i)=>s+i.qty,0);
  document.getElementById('cartCount').textContent=count;
  document.getElementById('cartTotal').textContent=fmt(total);
  document.getElementById('cartBar').classList.toggle('hidden',count===0);
}

// Липкая шапка — появляется когда основная шапка уходит за экран
function initStickyHeader(){
  const menuList=document.getElementById('menuList');
  const stickyHdr=document.getElementById('stickyHeader');
  const menuHdr=document.querySelector('.menu-header');
  if(!menuList||!stickyHdr||!menuHdr)return;
  menuList.addEventListener('scroll',()=>{
    const hdrBottom=menuHdr.getBoundingClientRect().bottom;
    stickyHdr.classList.toggle('visible',hdrBottom<60);
  },{passive:true});
}

// ─── CART SCREEN ────────────────────────────────────
function renderCartScreen(){
  const entries=Object.entries(cart).filter(([k,v])=>v.qty>0);
  const place=document.getElementById('placeBtn');
  if(place.dataset.locked!=='true')place.disabled=!entries.length;
  const subtotal=entries.reduce((s,[k,v])=>s+unitPrice(v)*v.qty,0);
  normalizeGuestCups();
  const cupsHtml=hasTeaInCart()?`<section class="cups-picker" aria-label="Количество кружек">
    <div><div class="cups-title">☕ Сколько кружек принести?</div><div class="cups-hint">Укажите число, чтобы не писать его в комментарии</div></div>
    <div class="cups-controls">
      <button type="button" class="cups-btn" data-action="adjustCups" data-delta="-1" aria-label="Уменьшить количество кружек">−</button>
      <span class="cups-count">${guestCups}</span>
      <button type="button" class="cups-btn" data-action="adjustCups" data-delta="1" aria-label="Увеличить количество кружек">+</button>
    </div>
  </section><div class="cups-summary">Кружки — ${guestCups} шт.</div>`:'';
  document.getElementById('cartList').innerHTML=entries.map(([key,item])=>
    `<div class="cart-row">
      <div class="cart-row-name">${esc(item.name)}</div>
      <div class="c-qty-row">
        <div class="c-qty-btn" data-action="cQty" data-key="${escAttr(key)}" data-delta="-1">−</div>
        <div class="c-qty-num">${item.qty}</div>
        <div class="c-qty-btn" data-action="cQty" data-key="${escAttr(key)}" data-delta="1">+</div>
      </div>
      <div class="cart-row-price">${fmt(unitPrice(item)*item.qty)}</div>
    </div>`
  ).join('')+cupsHtml;
  document.getElementById('cartSubtotal').textContent=fmt(subtotal);
  document.getElementById('cartGrand').textContent=fmt(subtotal);
  document.getElementById('cartTableLbl').textContent=tableNum;
  document.getElementById('cartBarLbl').textContent=BAR_NAME;
}

function openCart(){renderCartScreen();document.getElementById('conflictBox').innerHTML='';go('screen-cart');}
function closeCart(){go('screen-menu');}

function go(tid){
  const screens=document.querySelectorAll('.screen');
  const cur=[...screens].find(s=>s.classList.contains('active'));
  const tgt=document.getElementById(tid);
  if(!tgt||tgt===cur)return;
  const fwd=tid!=='screen-menu';
  if(cur){cur.classList.remove('active');cur.classList.add(fwd?'exit':'enter');setTimeout(()=>{if(!cur.classList.contains('active')){cur.classList.remove('exit','enter');cur.classList.add('hidden');}},400);}
  tgt.classList.remove('hidden','exit','enter');tgt.classList.add('active');
}

// ─── PLACE ORDER ────────────────────────────────────
async function guestAccessOpen(){
  if(!appReady)return false;
  if(!connected){flash('Нет связи. Дождитесь подключения и повторите.',true);return false;}
  const mode=(await get(ref(db,'quiz_tokens/_settings'))).val();
  if(mode&&mode.enabled!==true){showInvalid('disabled');return false;}
  const meta=(await get(ref(db,`tables/${sessionDate}_${tableNum}`))).val();
  if(todayStr()!==sessionDate||!meta||meta.status!=='open'||(meta.sid||'default')!==sessionId){showInvalid('closed');return false;}
  return true;
}
function reviewCartPrices(raw,entries){
  const products=new Map();
  for(const [category,group] of Object.entries(raw||{})){
    if(isHookahCategory(group))continue;
    for(const [item,product] of Object.entries(group?.items||{})){
      if(isGuestItem(product)&&!products.has(iKey(product)))products.set(iKey(product),{category,item,product});
    }
  }
  const changes=[],menuPrices=[];
  for(const [key,line] of entries){
    const row=products.get(key);
    if(!row||row.product.name!==line.name){
      changes.push('«'+line.name+'» больше нет в меню. Позиция удалена.');
      delete cart[key];
      continue;
    }
    const before=unitPrice(line),{category,item,product}=row;
    const price=product.price??0;
    line.price=Number(price);
    const check={category,item,name:product.name,price};
    if(line.option){
      const label=parseOption(line.option).label;
      const options=Object.entries(product.options||{});
      const match=options.find(([,value])=>value===line.option)
        ||options.find(([,value])=>parseOption(value).label===label);
      if(!match){
        changes.push(line.name+' · «'+label+'» больше недоступен. Выберите вариант в меню.');
        delete cart[key];
        continue;
      }
      [check.optionIndex,line.option]=match;
      check.option=line.option;
    }
    menuPrices.push(check);
    const after=unitPrice(line);
    if(before!==after)changes.push(line.name+' · '+fmt(before)+' → '+fmt(after)+' за шт.');
  }
  const cats=Array.isArray(raw)?raw:Object.values(raw||{});
  menuData=cats.map(c=>({...c,items:Array.isArray(c.items)?c.items:Object.values(c.items||{})}));
  if(!changes.length)return menuPrices;
  renderTabs();renderMenu();renderCartScreen();updateCartBar();
  setSendStatus(changes.join(' ')+' Проверьте сумму в корзине перед отправкой.');
  return null;
}

let orderSubmitting=false;
async function placeOrder(){
  if(!appReady||orderSubmitting)return;
  const entries=Object.entries(cart).filter(([k,v])=>v.qty>0);
  if(!entries.length)return;
  const unresolved=readPendingOrder();
  if(unresolved&&unresolved.table===tableNum&&unresolved.token===token&&!unresolved.retryable){await recoverPendingOrder();return;}
  if(!connected){
    setSendStatus('Заказ не отправлен: нет связи с сервером. Корзина сохранена — попробуйте после восстановления связи.');
    resetPlaceButton(false,'ПОВТОРИТЬ ОТПРАВКУ');return;
  }
  orderSubmitting=true;
  resetPlaceButton(true,'Отправляем…');
  setSendStatus('Отправляем заказ. Не закрывайте страницу и не нажимайте повторно.','pending');
  let slowTimer=setTimeout(()=>setSendStatus('Заказ всё ещё отправляется. Не закрывайте страницу и не нажимайте повторно.','pending'),7000);
  try{
    if(!await guestAccessOpen())return;
    const menuPrices=reviewCartPrices((await get(ref(db,'menu2'))).val(),entries);
    if(!menuPrices)return;
    // Stock conflict check
    const conflicts=[];
    for(const [key,cartItem] of entries){
      const menuItem=findItem(key);
      if(!menuItem)continue;
      const s=getStock(menuItem);
      if(s===null)continue;
      if(s<cartItem.qty)conflicts.push({key,name:cartItem.name,wanted:cartItem.qty,available:s});
    }
    if(conflicts.length){
      let html='';
      conflicts.forEach(c=>{
        if(c.available===0){html+=`❌ <b>${esc(c.name)}</b> закончилась — убрана из заказа<br>`;delete cart[c.key];}
        else{html+=`⚠️ <b>${esc(c.name)}</b>: хотели ${c.wanted} шт., осталось ${c.available} шт.<br>`;cart[c.key].qty=c.available;}
      });
      document.getElementById('conflictBox').innerHTML=`<div class="conflict-box">${html}</div>`;
      renderCartScreen();updateCartBar();
      return;
    }
    const stockChanges=stockTargets(entries);
    const combinedConflict=stockChanges.find(tx=>(Math.max(0,parseInt(tx.item.stock,10)||0)<tx.qty));
    if(combinedConflict){
      flash(`Недостаточно остатков: ${combinedConflict.name}`,true);
      return;
    }
    // A retry reuses the same number and order id, so a delayed first request cannot create a duplicate.
    const retry=readPendingOrder();
    let orderNum,orderId,createdAt;
    if(retry?.retryable&&retry.table===tableNum&&retry.token===token){
      ({orderNum,orderId,createdAt}=retry);
    }else{
      const numRes=await runTransaction(ref(db,'publicCounters/orderNum'),n=>(n||0)+1);
      orderNum=numRes.snapshot.val();orderId=push(ref(db,'orders')).key;createdAt=Date.now();
    }
    const note=document.getElementById('orderNote').value.trim();
    const total=entries.reduce((s,[k,v])=>s+unitPrice(v)*v.qty,0);
    const today=todayStr();
    // Build items obj
    const items={};
    entries.forEach(([key,ci],i)=>{
      const id=Date.now().toString(36)+'_'+i+'_'+Math.random().toString(36).slice(2,5);
      let name=ci.name;
      if(ci.addons){const sel=G_TEA_ADDONS.filter(a=>ci.addons[a]);if(sel.length)name+=` + ${sel.map(a=>a.toLowerCase()).join(', ')}`;}
      if(ci.option)name+=` — ${parseOption(ci.option).label}`;
      items[id]={id,name,qty:ci.qty,price:unitPrice(ci),status:'new'};
    });
    if(guestCups>0){const cid=Date.now().toString(36)+'_cups';const pl=guestCups===1?'кружка':guestCups<5?'кружки':'кружек';items[cid]={id:cid,name:`${guestCups} ${pl}`,qty:1,status:'new'};};
    const order={
      id:orderId,table:String(Number(tableNum))===tableNum?Number(tableNum):tableNum,
      items,note,priority:'normal',status:'new',
      createdAt,num:orderNum,date:today,sid:sessionId,source:'guest',total,createdByUid:auth.currentUser.uid
    };
    const pending={orderId,orderNum,createdAt,table:tableNum,token,sid:sessionId,date:sessionDate,cart:JSON.parse(JSON.stringify(cart)),guestCups,note,total,retryable:false};
    savePendingOrder(pending);
    const writes={
      ['tables/'+sessionDate+'_'+tableNum+'/billRevision']:orderId,
      [`orders/${orderId}`]:order,
      [`guestReceipts/${auth.currentUser.uid}/${orderId}`]:{orderId,orderNum,table:tableNum,createdAt,menuPrices,tableKey:sessionDate+'_'+tableNum,sid:sessionId}
    };
    if(!await guestAccessOpen()){clearPendingOrder();return;}
    stockChanges.forEach(tx=>{writes[tx.path]=increment(-tx.qty);});
    await update(ref(db),writes);
    showAcceptedOrder(pending);
  }catch(e){
    console.error(e);
    const result=await recoverPendingOrder();
    if(result==='missing'){
      try{
        const refreshedEntries=Object.entries(cart).filter(([,line])=>line.qty>0);
        const menuPrices=reviewCartPrices((await get(ref(db,'menu2'))).val(),refreshedEntries);
        if(!menuPrices){
          savePendingOrder({...readPendingOrder(),cart,guestCups});
          return;
        }
      }catch(refreshError){console.error('refresh menu before retry',refreshError);}
    }
    if(!result){
      setSendStatus('Заказ не отправлен. Корзина сохранена — попробуйте ещё раз.');
      resetPlaceButton(false,'ПОВТОРИТЬ ОТПРАВКУ');
    }
  }finally{
    clearTimeout(slowTimer);
    orderSubmitting=false;
    const pending=readPendingOrder();
    if(!pending)resetPlaceButton();
    else if(pending.retryable)resetPlaceButton(false,'ПОВТОРИТЬ ОТПРАВКУ');
  }
}

// ─── CALL WAITER ────────────────────────────────────
async function callWaiter(){
  try{
    if(!await guestAccessOpen())return;
    const newRef=push(ref(db,'waiterCalls'));
    await update(ref(db,'waiterCalls/'+newRef.key),{table:tableNum,calledAt:Date.now(),date:todayStr(),status:'pending'});
    flash('🔔 Официант уже идёт!');
    const btn=document.getElementById('waiterBtn');
    if(btn){
      btn.style.opacity='.4';btn.style.pointerEvents='none';
      btn.textContent='✓ Вызов отправлен';
      setTimeout(()=>{btn.style.opacity='';btn.style.pointerEvents='';btn.textContent='🔔 Позвать официанта';},30000);
    }
  }catch(e){flash('Ошибка — попробуйте ещё раз',true);}
}

function newOrder(){cart={};guestCups=0;activeCat=0;updateCartBar();renderTabs();renderMenu();go('screen-menu');}

// ─── UI HELPERS ──────────────────────────────────────
function showInvalid(reason){
  finishStartup();
  appReady=false;
  document.getElementById('app').style.display='none';
  document.getElementById('screen-loading').classList.add('hidden');
  document.getElementById('screen-invalid').classList.remove('hidden');
  if(reason==='closed'){
    document.getElementById('invalidTitle').textContent='Стол закрыт';
    document.getElementById('invalidBody').textContent='Этот стол уже закрыт. Попросите официанта открыть новую сессию.';
  }
  if(reason==='disabled'){
    document.getElementById('invalidTitle').textContent='QR-заказы сейчас выключены';
    document.getElementById('invalidBody').textContent='Мероприятие завершено или ещё не началось. Когда приём заказов включат, этот же QR-код снова заработает.';
  }
  if(reason==='unavailable'){
    document.getElementById('invalidTitle').textContent='Не удалось проверить доступ';
    document.getElementById('invalidBody').textContent='Проверьте интернет и обновите страницу.';
  }
}
function showApp(){
  finishStartup();
  document.getElementById('screen-loading').classList.add('hidden');
  document.getElementById('app').style.display='block';
  document.getElementById('tableLbl').textContent=tableNum;
  const sl=document.getElementById('stickyTableLbl');
  if(sl)sl.textContent=tableNum;
  initStickyHeader();
}
function finishStartup(){
  startupFinished=true;clearTimeout(startupFallbackTimer);
}
function setConn(ok){
  clearTimeout(offlineNoticeTimer);
  if(ok)everConnected=true;
  const banner=document.getElementById('offlineBanner');
  banner.style.display='none';
  document.getElementById('connDot').style.background=ok?'var(--green)':everConnected?'var(--red)':'var(--muted)';
  if(navigator.onLine===false){
    banner.textContent='Нет подключения к интернету. Проверьте Wi-Fi или мобильную сеть.';
    banner.style.display='block';
  }else if(!ok&&everConnected&&appReady){
    offlineNoticeTimer=setTimeout(()=>{
      if(connected||!appReady)return;
      banner.textContent='Связь с сервером потеряна. Подключаемся снова…';
      banner.style.display='block';
    },1500);
  }
}
window.addEventListener('offline',()=>{connected=false;setConn(false);});
window.addEventListener('online',()=>setConn(connected));
function flash(msg,isErr){
  const el=document.getElementById('flash');
  el.textContent=msg;el.classList.toggle('err',!!isErr);el.classList.add('show');
  clearTimeout(flashTmr);flashTmr=setTimeout(()=>el.classList.remove('show'),2800);
}
function todayStr(){const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
function pad(n){return String(n).padStart(2,'0');}
function fmt(n){return(Number(n)||0).toLocaleString('ru-RU')+' ₽';}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function escAttr(s){return esc(s).replace(/"/g,'&quot;').replace(/'/g,'&#39;');}

document.addEventListener('click',e=>{
  if(e.target.closest('[data-action="reloadAccess"]')){location.reload();return;}
  if(!appReady)return;
  const el=e.target.closest('[data-action]');
  if(!el)return;
  const a=el.dataset.action;
  if(orderSubmitting&&['addItem','remItem','toggleAddon','selectOption','adjustCups','cQty','openCart','closeCart','newOrder'].includes(a))return;
  if(a==='setCat')setCat(Number(el.dataset.index)||0);
  else if(a==='adjustCups')adjustCups(Number(el.dataset.delta)||0);
  else if(a==='addItem')addItem(el.dataset.key);
  else if(a==='remItem')remItem(el.dataset.key);
  else if(a==='toggleAddon')toggleAddon(el.dataset.key,el.dataset.addon);
  else if(a==='selectOption')selectOption(el.dataset.key,el.dataset.option);
  else if(a==='toggleGroup')toggleGroup(el.dataset.group);
  else if(a==='cQty')cQty(el.dataset.key,Number(el.dataset.delta)||0);
  else if(a==='openCart')openCart();
  else if(a==='closeCart')closeCart();
  else if(a==='placeOrder')placeOrder();
  else if(a==='newOrder')newOrder();
  else if(a==='callWaiter')callWaiter();
});
