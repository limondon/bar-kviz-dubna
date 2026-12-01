import{S}from'./state.js';
import{auth,signInWithEmailAndPassword}from'./firebase.js';
import{fl,lockScroll,unlockScroll}from'./utils.js';
import{updateNotifBtn,enableNotifications}from'./notifications.js';
import{renderAll,buildQuickTableBtns,renderStats,stopStatsArchive}from'./render.js';
import{renderTables,renderClosed,showQR,openQrPicker}from'./tables.js';
import{renderMenuPage}from'./menu.js';
import{renderCalls}from'./calls.js';

// ─── TAB SWITCH ───────────────────────────────────────
export function sw(tab){
  if(tab!=='stats')stopStatsArchive();
  S.activeTab=tab;
  document.querySelectorAll('#tabsBar .tab').forEach(t=>t.classList.toggle('active',(t.getAttribute('onclick')||'').includes("'"+tab+"'")));
  document.querySelectorAll('.bnav-item').forEach(t=>t.classList.toggle('active',t.id==='bn-'+tab));
  document.querySelectorAll('.sidebar-item').forEach(t=>t.classList.toggle('active',t.id==='sb-'+tab));
  document.querySelectorAll('.section-page').forEach(p=>p.classList.remove('active'));
  const pg=document.getElementById('page-'+tab);if(pg)pg.classList.add('active');
  if(tab==='queue'||tab==='ready')renderAll();
  if(tab==='tables')renderTables();
  if(tab==='done')renderClosed();
  if(tab==='stats')renderStats();
  if(tab==='menu')renderMenuPage();
  if(tab==='calls')renderCalls();
}
export function setQF(f){S.qf=f;renderAll();}
export function pickTable(val){const inp=document.getElementById('inpTable');if(inp){inp.value=val;inp.dispatchEvent(new Event('input',{bubbles:true}));}buildQuickTableBtns();}

// ─── DEVICE / TABS ────────────────────────────────────
function getDevice(){const w=window.innerWidth;if(w>=1024)return'desktop';if(w>=768)return'tablet';return'phone';}

function getTabDefs(){
  if(S.role==='barman')return[{id:'queue',label:'Очередь',ico:'📋',badge:'bQ'},{id:'tables',label:'Столики',ico:'🪑',badge:'bT',badgeCls:'bp'},{id:'done',label:'Закрытые',ico:'✅',badge:'bD'},{id:'calls',label:'Вызовы',ico:'🔔',badge:'bC',badgeCls:'bg'}];
  if(S.role==='waiter')return[{id:'new',label:'+ Заказ',ico:'➕'},{id:'ready',label:'Забрать',ico:'🛎️',badge:'bR',badgeCls:'bg'},{id:'queue',label:'Очередь',ico:'📋',badge:'bQ'},{id:'tables',label:'Столики',ico:'🪑',badge:'bT',badgeCls:'bp'},{id:'done',label:'Закрытые',ico:'✅',badge:'bD'},{id:'calls',label:'Вызовы',ico:'🔔',badge:'bC',badgeCls:'bg'}];
  return[{id:'new',label:'+ Заказ',ico:'➕'},{id:'queue',label:'Очередь',ico:'📋',badge:'bQ'},{id:'ready',label:'Забрать',ico:'🛎️',badge:'bR',badgeCls:'bg'},{id:'tables',label:'Столики',ico:'🪑',badge:'bT',badgeCls:'bp'},{id:'done',label:'Закрытые',ico:'✅',badge:'bD'},{id:'calls',label:'Вызовы',ico:'🔔',badge:'bC',badgeCls:'bg'}];
}

export function buildTabs(){
  const tabDefs=getTabDefs();
  const bar=document.getElementById('tabsBar');
  bar.innerHTML=tabDefs.map(t=>`<div class="tab" onclick="sw('${t.id}')">${t.label}${t.badge?` <span class="bdg${t.badgeCls?` ${t.badgeCls}`:''}" id="${t.badge}">0</span>`:''}</div>`).join('');
  buildBottomNav(tabDefs);buildSidebar(tabDefs);
  applyDeviceLayout(getDevice());
}

function buildBottomNav(tabs){
  const nav=document.getElementById('bottomNav');
  nav.innerHTML=tabs.map(t=>`<div class="bnav-item" id="bn-${t.id}" onclick="sw('${t.id}')"><span class="bnav-ico">${t.ico}</span><span class="bnav-lbl">${t.label.replace('+ ','')}</span>${t.badge?`<span class="bnav-badge${t.badgeCls==='bg'?' green':t.badgeCls==='bp'?' purple':''}" id="bnb-${t.badge}"></span>`:''}</div>`).join('')+`<div class="bnav-item" id="bn-settings" onclick="toggleSettingsMenu()"><span class="bnav-ico">⚙️</span><span class="bnav-lbl">Ещё</span></div>`;
}

// ─── ЕДИНЫЙ СПИСОК ДОП. ПУНКТОВ ──────────────────────
function getExtraTabItems(){
  if(S.role!=='admin')return[];
  return[{ico:'📊',label:'Статистика',id:'stats'},{ico:'📋',label:'Меню',id:'menu'}];
}
function getActionItems(){
  const a=[{ico:'📜',label:'Лог доставок',fn:'openDeliveryLog'},{ico:'⚙️',label:'Сменить роль',fn:'openRoleModal'}];
  if(S.role==='admin'){
    a.push({ico:'🧾',label:'Касса Эвотор',fn:'openCashSettings'});
    a.push({ico:'🔐',label:'Сменить пароль',fn:'changePassword'});
    a.push({ico:'🔢',label:'Сбросить счётчик заказов',fn:'resetOrderCounter'});
  }
  return a;
}

function buildSidebar(tabs){
  const sb=document.getElementById('sidebar');
  const roleNames={waiter:'🛎️ Официант',barman:'🍹 Бармен',admin:'👑 Менеджер'};
  const extraTabs=getExtraTabItems();
  const actions=getActionItems();
  sb.innerHTML=`<div style="padding:0 20px 16px;border-bottom:1px solid var(--border);margin-bottom:8px;"><div style="display:flex;align-items:center;gap:8px;"><span style="font-family:'Bebas Neue',sans-serif;font-size:22px;color:var(--accent);letter-spacing:2px;">1708</span></div><div style="font-size:11px;color:var(--muted);margin-top:2px;">${roleNames[S.role]||''}</div></div>
    ${tabs.map(t=>`<div class="sidebar-item" id="sb-${t.id}" onclick="sw('${t.id}')"><span class="sidebar-ico">${t.ico}</span><span>${t.label}</span>${t.badge?`<span class="sidebar-badge${t.badgeCls==='bg'?' green':t.badgeCls==='bp'?' purple':''}" id="sbb-${t.badge}"></span>`:''}</div>`).join('')}
    ${extraTabs.map(t=>`<div class="sidebar-item" id="sb-${t.id}" onclick="sw('${t.id}')"><span class="sidebar-ico">${t.ico}</span><span>${t.label}</span></div>`).join('')}
    <div style="margin-top:auto;padding:10px 20px;border-top:1px solid var(--border);">
      <div onclick="openDeliveryLog()" style="font-family:'Bebas Neue',sans-serif;font-size:11px;letter-spacing:1px;color:var(--accent);margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
        <span>📜 ЛОГ ДОСТАВОК</span>
        <span style="font-family:'IBM Plex Mono',monospace;font-size:9px;color:var(--muted);letter-spacing:0;">всё →</span>
      </div>
      <div id="sidebarLogList"></div>
    </div>
    <div style="padding:10px 20px;border-top:1px solid var(--border);">
      ${actions.filter(a=>a.fn!=='openDeliveryLog').map(a=>`<div onclick="${a.fn}()" style="font-size:11px;color:var(--muted);cursor:pointer;padding:6px 0;">${a.ico} ${a.label}</div>`).join('')}
      <div class="notif-btn" onclick="enableNotifications()" style="font-size:11px;cursor:pointer;padding:6px 0;"></div>
    </div>`;
  updateNotifBtn();
  if(window.renderDeliveryLogSidebar)window.renderDeliveryLogSidebar();
}

function applyDeviceLayout(device){
  const bottomNav=document.getElementById('bottomNav');const sidebar=document.getElementById('sidebar');
  const tabsBar=document.getElementById('tabsBar');const desktopLayout=document.getElementById('desktopLayout');
  if(device==='phone'){bottomNav.style.display='flex';sidebar.style.display='none';tabsBar.style.display='none';desktopLayout.style.display='block';}
  else if(device==='tablet'){bottomNav.style.display='none';sidebar.style.display='none';tabsBar.style.display='flex';desktopLayout.style.display='block';}
  else{bottomNav.style.display='none';sidebar.style.display='flex';tabsBar.style.display='none';desktopLayout.style.display='grid';}
  if(device!=='phone')document.getElementById('settingsPopup')?.remove();
  scheduleBottomNavViewport();
}

// iOS can scroll/resize the visible viewport without updating the layout
// viewport used by bottom:0. Anchor the dock to the visible edge instead.
let bottomNavFrame=0;
function syncBottomNavViewport(){
  const nav=document.getElementById('bottomNav'),viewport=window.visualViewport;
  if(!nav)return;
  const popup=document.getElementById('settingsPopup');
  const editing=document.activeElement?.matches('input:not([type=button]):not([type=checkbox]):not([type=radio]),textarea,[contenteditable=true]');
  // WebKit can retain the keyboard-sized visual viewport after the field loses focus.
  const staleKeyboardHeight=viewport && !editing && viewport.scale===1 &&
    window.innerHeight-viewport.height-viewport.offsetTop>120;
  if(getDevice()!=='phone'||!viewport||!Number.isFinite(viewport.height)||viewport.height<=0||!nav.offsetHeight||staleKeyboardHeight){
    nav.classList.remove('viewport-anchored');nav.style.removeProperty('--bottom-nav-top');
    if(popup){popup.style.top='auto';popup.style.bottom=(nav.offsetHeight+8)+'px';popup.style.maxHeight='calc(100% - '+(nav.offsetHeight+16)+'px)';popup.style.overflowY='auto';}
    return;
  }
  const top=Math.max(0,viewport.offsetTop+viewport.height-nav.offsetHeight)+'px';
  if(nav.style.getPropertyValue('--bottom-nav-top')!==top)nav.style.setProperty('--bottom-nav-top',top);
  nav.classList.add('viewport-anchored');
  if(popup){
    popup.style.maxHeight=Math.max(0,viewport.height-nav.offsetHeight-16)+'px';
    popup.style.overflowY='auto';popup.style.bottom='auto';
    popup.style.top=Math.max(viewport.offsetTop,parseFloat(top)-popup.offsetHeight-8)+'px';
  }
}
function scheduleBottomNavViewport(){
  if(bottomNavFrame)return;
  bottomNavFrame=requestAnimationFrame(()=>{bottomNavFrame=0;syncBottomNavViewport();});
}
document.addEventListener('focusin',scheduleBottomNavViewport);
document.addEventListener('focusout',scheduleBottomNavViewport);
window.visualViewport?.addEventListener('resize',scheduleBottomNavViewport);
window.visualViewport?.addEventListener('scroll',scheduleBottomNavViewport,{passive:true});
window.addEventListener('resize',scheduleBottomNavViewport);
window.addEventListener('scroll',scheduleBottomNavViewport,{passive:true});
window.addEventListener('pageshow',scheduleBottomNavViewport);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleBottomNavViewport();});
if(typeof ResizeObserver!=='undefined'){
  const nav=document.getElementById('bottomNav');
  if(nav)new ResizeObserver(scheduleBottomNavViewport).observe(nav);
}

let resizeTimer;
window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(S.role)applyDeviceLayout(getDevice());},120);});

export function toggleSettingsMenu(){
  let popup=document.getElementById('settingsPopup');if(popup){popup.remove();return;}
  popup=document.createElement('div');popup.id='settingsPopup';
  popup.style.cssText=`position:fixed;bottom:${document.getElementById('bottomNav').offsetHeight+8}px;right:8px;z-index:300;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:8px;min-width:180px;box-shadow:0 -4px 24px rgba(0,0,0,.4);animation:slideUp .2s ease;`;
  const extraTabs=getExtraTabItems();
  const actions=getActionItems();
  const items=[
    ...extraTabs.map(t=>({ico:t.ico,label:t.label,action:()=>{sw(t.id);popup.remove();}})),
    ...actions.map(a=>({ico:a.ico,label:a.label,action:()=>{popup.remove();window[a.fn]();}})),
  ];
  popup.innerHTML=items.map((it,i)=>`<div id="spItem${i}" style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;cursor:pointer;font-size:13px;color:var(--text);font-family:'IBM Plex Mono',monospace;">${it.ico} ${it.label}</div>`).join('');
  document.body.appendChild(popup);
  scheduleBottomNavViewport();
  items.forEach((it,i)=>{const el=document.getElementById('spItem'+i);if(el)el.addEventListener('click',it.action);});
  setTimeout(()=>{document.addEventListener('click',function h(e){if(!popup.contains(e.target)&&!e.target.closest('#bn-settings')){popup.remove();}document.removeEventListener('click',h);});},0);
}

// ─── ROLE ─────────────────────────────────────────────
export function openRoleModal(){
  S.pendingRole=S.role;
  document.querySelectorAll('.rc').forEach(c=>c.classList.remove('sel'));
  if(S.role){const m={waiter:'rw',barman:'rb',admin:'ra'};document.querySelector('.rc.'+m[S.role])?.classList.add('sel');}
  document.getElementById('roleClose').style.display=S.role?'block':'none';
  document.getElementById('roleOverlay').classList.remove('hidden');
  lockScroll();
}
export function closeRoleModal(){document.getElementById('roleOverlay').classList.add('hidden');unlockScroll();}
export function pickRole(r){
  S.pendingRole=r;
  document.querySelectorAll('.rc').forEach(c=>c.classList.remove('sel'));
  const m={waiter:'rw',barman:'rb',admin:'ra'};
  document.querySelector('.rc.'+m[r])?.classList.add('sel');
}
export function confirmRole(){
  if(!S.pendingRole){fl('fInfo','Выберите роль!');return;}
  S.role=S.pendingRole;localStorage.setItem('bar_role',S.role);
  closeRoleModal();applyRole();
  fl('fOk','Роль: '+{waiter:'Официант',barman:'Бармен',admin:'Менеджер'}[S.role]);
}
export function applyRole(){
  const lbl={waiter:'🛎️ Официант',barman:'🍹 Бармен',admin:'👑 Менеджер'};
  const cls={waiter:'rb-waiter',barman:'rb-barman',admin:'rb-admin'};
  const hr=document.getElementById('hRole');hr.textContent=lbl[S.role];hr.className='rbadge '+cls[S.role];
  buildTabs();renderAll();buildQuickTableBtns();
  let hnotif=document.getElementById('hNotif');
  if(!hnotif){hnotif=document.createElement('span');hnotif.id='hNotif';hnotif.className='notif-btn';hnotif.style.cssText='font-size:11px;cursor:pointer;padding:4px 8px;border-radius:12px;border:1px solid;white-space:nowrap;display:none;';hnotif.onclick=enableNotifications;document.querySelector('.hright').insertBefore(hnotif,document.querySelector('.dot'));}
  hnotif.style.display=(S.role==='barman'||S.role==='admin')?'flex':'none';
  if(S.role==='barman'||S.role==='admin')updateNotifBtn();
  let hQR=document.getElementById('hQR');
  if(!hQR){hQR=document.createElement('span');hQR.id='hQR';hQR.onclick=()=>{if(!S.qf||S.qf==='all')openQrPicker();else showQR(S.qf);};hQR.style.cssText='font-size:20px;cursor:pointer;padding:4px 6px;min-height:44px;display:none;align-items:center;';hQR.title='Показать QR гостям';hQR.textContent='📱';document.querySelector('.hright').insertBefore(hQR,document.querySelector('.dot'));}
  hQR.style.display=(S.role==='waiter'||S.role==='admin')?'flex':'none';
}

// ─── PASSWORD ─────────────────────────────────────────
export function checkPassword(){
  return staffLogin();
}
async function staffLogin(){
  const email=(document.getElementById('emailInput')?.value||'').trim();
  const pass=document.getElementById('passwordInput')?.value||'';
  const err=document.getElementById('passwordError');
  const btn=document.getElementById('loginBtn');
  if(!email||!pass){if(err)err.textContent='Введите email и пароль';return;}
  if(btn){btn.disabled=true;btn.style.opacity='.6';}
  try{
    await signInWithEmailAndPassword(auth,email,pass);
    localStorage.setItem('bar_staff_email',email);
    localStorage.setItem('bar_auth',Date.now().toString());
    localStorage.setItem('bar_auth_ok','1');
    document.getElementById('passwordOverlay').classList.add('hidden');
    const sr=localStorage.getItem('bar_role');
    if(sr){S.role=sr;applyRole();}else openRoleModal();
    await window.startApp?.();
  }catch(e){
    if(err){err.textContent='Неверный email или пароль';setTimeout(()=>err.textContent='',2500);}
    const inp=document.getElementById('passwordInput');if(inp){inp.value='';inp.focus();}
  }finally{if(btn){btn.disabled=false;btn.style.opacity='';}}
}
export function openPasswordModal(){
  const email=document.getElementById('emailInput');
  if(email&&!email.value)email.value=localStorage.getItem('bar_staff_email')||'';
  document.getElementById('passwordOverlay').classList.remove('hidden');
  setTimeout(()=>document.getElementById(email?.value?'passwordInput':'emailInput')?.focus(),100);
}
export function checkAuth(){
  return !!auth.currentUser?.email;
}
export async function changePassword(){
  fl('fInfo','Пароль персонала меняется в Firebase Authentication');
}

export function toggleBill(cardId){
  const b=document.getElementById('body-'+cardId),c=document.getElementById('chev-'+cardId);
  if(!b)return;const open=b.classList.contains('open');b.classList.toggle('open',!open);c.classList.toggle('open',!open);
}
