const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
async function setup(page,{orders={},waiterCalls={},menu2,tables}={}){
  const date=new Date().toLocaleDateString('en-CA');
  let data={orders,menu2:[{cat:'Напитки',items:[{name:'Вода',price:100,stock:10}]},{cat:'Чай листовой',items:[{name:'Сенча',price:300,stock:10}]}],tables:{[date+'_1']:{status:'open',date,tNum:'1',token:'test-token',sid:'session',openedAt:Date.now()}},publicCounters:{orderNum:0},config:{},waiterCalls};
  const errors=[],external=[];
  if(menu2!==undefined)data.menu2=menu2;
  if(tables!==undefined)data.tables=tables;
  page.on('pageerror',error=>errors.push(error.message));
  await page.exposeFunction('__syncDb',next=>{data=next;});
  await page.addInitScript(()=>{
    localStorage.setItem('bar_role','admin');
    window.__beeps=0;
    const param={setValueAtTime(){},linearRampToValueAtTime(){}};
    window.AudioContext=class{
      state='running';currentTime=0;destination={};
      createBuffer(){return {};}
      createBufferSource(){return {connect(){},start(){}};}
      createOscillator(){return {frequency:param,connect(){},start(){window.__beeps++;},stop(){}};}
      createGain(){return {gain:param,connect(){}};}
      async resume(){} async close(){}
    };
    // Sound must work even when system notifications are denied.
    window.Notification=class{static permission='denied';static async requestPermission(){return 'denied';}};
  });
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='www.gstatic.com'&&/firebase-(app|auth|database)\.js$/.test(url.pathname))return route.fulfill({contentType:'text/javascript',body:'export * from "https://bar.test/__sdk.js";'});
    if(url.origin!=='https://bar.test'){
      if(!['fonts.googleapis.com','fonts.gstatic.com','cdnjs.cloudflare.com'].includes(url.hostname))external.push(url.href);
      return route.abort();
    }
    if(url.pathname==='/__sdk.js')return route.fulfill({contentType:'text/javascript',body:`
      let data=${JSON.stringify(data)},counter=0;const listeners=new Map();
      const clone=v=>v==null?null:structuredClone(v);
      const read=p=>p==='.info/connected'?(window.__connected??true):p.split('/').filter(Boolean).reduce((v,k)=>v?.[k],data);
      const snap=p=>({val:()=>clone(read(p)),exists:()=>read(p)!=null});
      const write=(p,value)=>{const parts=p.split('/').filter(Boolean);if(!parts.length){data=clone(value);return;}let node=data;for(const key of parts.slice(0,-1))node=node[key]??={};if(value==null)delete node[parts.at(-1)];else node[parts.at(-1)]=clone(value);};
      const emit=()=>{for(const [p,cbs]of listeners)for(const cb of cbs)if(!(p==='menu2'&&window.__pauseMenuListener))queueMicrotask(()=>cb(snap(p)));};
      export const initializeApp=()=>({}),getDatabase=()=>({}),ref=(db,p='')=>({path:p});
      export const orderByChild=key=>({key}),startAt=min=>({min}),endAt=max=>({max}),equalTo=eq=>({eq});
      export const query=(r,...constraints)=>Object.assign({},r,...constraints);
      const manager={email:'manager@1708.local',uid:'staff'},auth={currentUser:manager};
      export const initializeAuth=()=>auth,indexedDBLocalPersistence={},browserLocalPersistence={},browserSessionPersistence={};
      export const getAuth=()=>auth,signInAnonymously=async()=>{auth.currentUser={uid:'guest'};return{user:auth.currentUser};},signInWithEmailAndPassword=async()=>{auth.currentUser=manager;return{user:manager};};
      export function onAuthStateChanged(a,cb){queueMicrotask(()=>cb(a.currentUser));return ()=>{};}
      const waitingReads=[],initialReads=[];
      async function waitForBoot(){
        if(window.__waitForParallelBoot&&!window.__parallelBootReleased){
          await new Promise(resolve=>{
            initialReads.push(resolve);
            if(initialReads.length===4){window.__parallelBootReleased=true;initialReads.splice(0).forEach(done=>done());}
          });
        }
        if(window.__databaseReady===false)await new Promise(resolve=>waitingReads.push(resolve));
      }
      export const get=async r=>{
        if(r.path==='menu2')window.__menuReads=(window.__menuReads||0)+1;
        await waitForBoot();
        if(r.key){
          const values=Object.fromEntries(Object.entries(read(r.path)||{}).filter(([,v])=>r.eq===undefined||v?.[r.key]===r.eq));
          return {val:()=>clone(values),exists:()=>Object.keys(values).length>0};
        }
        return snap(r.path);
      };
      export const increment=n=>({'.sv':{increment:n}});
      export const push=r=>({key:'order_'+Date.now()+'_'+(++counter)}),serverTimestamp=()=>Date.now();
      export function forceLongPolling(){window.__longPollingFallbacks=(window.__longPollingFallbacks||0)+1;}
      export function goOffline(){window.__connected=false;emit();}
      export function goOnline(){window.__connected=true;window.__databaseReady=true;waitingReads.splice(0).forEach(done=>done());emit();}
      export function onValue(r,listener){
        const cb=!r.key?listener:snapshot=>{
          const values=Object.fromEntries(Object.entries(snapshot.val()||{}).filter(([,o])=>{
            const v=o?.[r.key]??'';
            return (r.min===undefined||v>=r.min)&&(r.max===undefined||v<=r.max)&&(r.eq===undefined||v===r.eq);
          }));
          listener({val:()=>values});
        };
        if(!listeners.has(r.path))listeners.set(r.path,new Set());listeners.get(r.path).add(cb);
        if(r.path==='menu2'){
          window.__menuListeners=(window.__menuListeners||0)+1;
          waitForBoot().then(()=>cb(snap(r.path)));
        }else queueMicrotask(()=>cb(snap(r.path)));
        return ()=>listeners.get(r.path).delete(cb);}
      export async function update(r,values){
        const hasOrder=r.path===''&&Object.keys(values).some(key=>key.startsWith('orders/'));
        if(window.__failCalls&&r.path==='waiterCalls'){window.__failCalls=false;throw new Error('PERMISSION_DENIED');}
        if(window.__failTables&&r.path.startsWith('tables')){window.__failTables=false;throw new Error('Test table write rejected');}
        if(window.__failOrder&&(/^orders\\/[^/]+$/.test(r.path)||(r.path===''&&Object.keys(values).some(key=>/^orders\\/[^/]+$/.test(key))))){window.__failOrder=false;throw new Error('Test rejected write');}
        if(window.__hangOrder&&hasOrder){window.__hangOrder=false;return new Promise(()=>{});}
        const guard=Object.entries(values).find(([key])=>key.startsWith('config/tableChanges/'))?.[1];
        if(guard){
          const race=window.__tableRace||window.__orderRace;
          if(race){
            window.__tableRace=window.__orderRace=null;
            write(race.path,race.value);await window.__syncDb(clone(data));emit();
            if(race.path.startsWith('orders/'))throw Error('Order changed');
          }
          if(window.__failTables||window.__failStatus){
            window.__failTables=window.__failStatus=false;
            throw Error('Test visit change rejected');
          }
          const table=read('tables/'+guard.source);
          if((table?.status||'missing')!==guard.status||(table?.sid||'default')!==guard.sid||
            (table?.openedAt||0)!==guard.openedAt||(table?.billRevision||'')!==guard.billRevision||
            (guard.destination&&read('tables/'+guard.destination)))throw Error('Visit changed');
          for(const [id,expected] of Object.entries(guard.orderChecks)){
            const order=read('orders/'+id);
            if(!order||order.date!==expected.date||order.table!==expected.table||(order.sid||'default')!==expected.sid||
              (order.revision||'')!==expected.revision)throw Error('Order changed');
          }
        }
        const receipt=Object.entries(values).find(([key])=>key.startsWith('staffReceipts/'));
        if(receipt){
          if(window.__staffRace){const race=window.__staffRace;delete window.__staffRace;write(race.path,race.value);await window.__syncDb(clone(data));emit();}
          const [key,v]=receipt,table=read('tables/'+v.tableKey);
          if(read(key)||(table?.status||'missing')!==v.previousStatus||(table?.sid||'default')!==v.previousSid||(table?.openedAt||0)!==v.previousOpenedAt)throw Error('Visit changed');
        }
        for(const [path,value]of Object.entries(values))if(value?.['.sv']){
          const stock=Number(read([r.path,path].filter(Boolean).join('/')))+value['.sv'].increment;
          if(stock<0)throw Error('Stock exhausted');values[path]=stock;
        }
        for(const [key,value]of Object.entries(values))write([r.path,key].filter(Boolean).join('/'),value);
        await window.__syncDb(clone(data));emit();
        if(window.__ackLostOrder&&hasOrder){window.__ackLostOrder=false;throw new Error('Test lost acknowledgement');}
      }
      export async function set(r,value){
        if(r.path==='menu2'){
          const validate=v=>{if(v===undefined)throw new Error('Firebase values cannot contain undefined');if(v&&typeof v==='object')Object.values(v).forEach(validate);};validate(value);
        }
        write(r.path,value);await window.__syncDb(clone(data));emit();
      }
      // database.rules.json grants staff writes at waiterCalls/$callId, not its parent.
      export async function remove(r){if(r.path==='waiterCalls')throw new Error('PERMISSION_DENIED');return set(r,null);}
      export async function runTransaction(r,fn){
        if(r.path.startsWith('config/evotor/')&&window.__failCash){window.__failCash=false;throw new Error('Test cash transfer write rejected');}
        if(r.path.startsWith('config/evotor/')&&window.__delayCash)await new Promise(resolve=>setTimeout(resolve,window.__delayCash));
        if(r.path.startsWith('orders/')&&window.__delayStatus)await new Promise(resolve=>setTimeout(resolve,window.__delayStatus));
        if(r.path.startsWith('orders/')&&window.__failStatus){window.__failStatus=false;throw new Error('Test status write rejected');}
        if(r.path.startsWith('tables/')&&window.__failTables){window.__failTables=false;throw new Error('Test table write rejected');}
        if(r.path==='menu2'&&window.__failMenu){window.__failMenu=false;throw new Error('Test menu write rejected');}
        let next=fn(clone(read(r.path)));
        if(r.path.startsWith('tables/')&&window.__tableRace){const race=window.__tableRace;window.__tableRace=null;write(race.path,race.value);await window.__syncDb(clone(data));emit();next=fn(clone(read(r.path)));}
        if(r.path.startsWith('orders/')&&window.__orderRace){const race=window.__orderRace;window.__orderRace=null;write(race.path,race.value);await window.__syncDb(clone(data));emit();next=fn(clone(read(r.path)));}
        if(r.path==='menu2'&&window.__menuRace){write('menu2',window.__menuRace);window.__menuRace=null;await window.__syncDb(clone(data));emit();next=fn(clone(read(r.path)));}
        if(next===undefined)return {committed:false,snapshot:snap(r.path)};await set(r,next);return {committed:true,snapshot:snap(r.path)};
      }
      window.__remoteSet=(p,v)=>set(ref(null,p),v);
      window.__setConnected=v=>{window.__connected=v;emit();};
    `});
    const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:'Not found'});
    const type={'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.png':'image/png'}[path.extname(file)]||'application/octet-stream';
    return route.fulfill({contentType:type,body:fs.readFileSync(file)});
  });
  return {data:()=>structuredClone(data),errors,external};
}
async function staff(page){await page.goto('https://bar.test/');await page.waitForFunction(()=>!!window.sw);await page.evaluate(()=>sw('new'));}
async function guest(page){await page.goto('https://bar.test/guest.html?table=1&token=test-token');await page.locator('[data-action=addItem]').first().waitFor();}
module.exports={setup,staff,guest};
