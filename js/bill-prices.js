import{S}from'./state.js';
import{isCashCup}from'./cash-bill.js';
import{db,ref,push,runTransaction}from'./firebase.js';
import{baseItemName,itemExtraPrice,normalizeOrder,fl}from'./utils.js';

const key=name=>String(name||'').trim().toLowerCase();
function indexMenu(menu){
  const index=new Map();
  for(const category of menu)for(const item of category.items||[]){
    if(item?.name)index.set(key(item.name),index.has(key(item.name))?null:item);
  }
  return index;
}

// The marker commits in the same transaction as the menu price, so another
// staff client can finish applying a correction after a disconnect.
export function markBillPriceChanges(previous,next,now){
  const before=indexMenu(previous);
  for(const item of indexMenu(next).values()){
    if(!item)continue;
    const old=before.get(key(item.name));
    if(old&&Number(old.price)!==Number(item.price)&&Number.isFinite(Number(item.price))&&Number(item.price)>=0)
      item.billPriceChangedAt=now;
  }
}

function corrected(order,index){
  const table=S.tablesMeta[order.date+'_'+order.table];
  if(table?.status!=='open'||(table.sid||'default')!==(order.sid||'default'))return;
  let changed=false;
  for(const line of order.items){
    const full=key(line.name),exact=index.has(full);
    const product=index.get(exact?full:key(baseItemName(line.name)));
    if(!product?.billPriceChangedAt)continue;
    const price=Math.round((Number(product.price)+(exact?0:itemExtraPrice(line.name)))*100)/100;
    if(!Number.isFinite(price)||price<0||line.price!=null&&Number(line.price)===price)continue;
    line.price=price;changed=true;
  }
  return changed;
}

let savedProducts=new Map();
export function receiveBillPriceMenu(menu){savedProducts=indexMenu(menu);}
const pending=new Set();
function needsCorrection(order){
  return corrected({...order,items:order.items.map(item=>({...item}))},savedProducts);
}
export function visitPricePending(date,table,sid){
  return S.orders.some(o=>o.date===date&&String(o.table)===String(table)&&(o.sid||'default')===sid&&(pending.has(o.id)||needsCorrection(o)));
}
export function reconcileBillPrices(){
  const index=savedProducts;
  if(![...index.values()].some(p=>p?.billPriceChangedAt))return;
  for(const order of S.orders){
    if(pending.has(order.id)||!needsCorrection(order))continue;
    pending.add(order.id);
    runTransaction(ref(db,'orders/'+order.id),raw=>{
      if(!raw)return;
      const normalized=normalizeOrder({...raw,items:JSON.parse(JSON.stringify(raw.items||{}))});
      if(!corrected(normalized,savedProducts))return;
      const items=typeof raw.items==='string'?{}:JSON.parse(JSON.stringify(raw.items||{}));
      for(const {_fbKey,...line} of normalized.items){
        if(typeof raw.items==='string')items[_fbKey]=line;
        else if(line.price!=null)items[_fbKey].price=line.price;
      }
      const result={...raw,items,revision:push(ref(db,'orders')).key};
      const billItems=normalized.items.filter(item=>!isCashCup(item.name));
      if(raw.total!=null&&billItems.every(i=>i.price!=null))
        result.total=billItems.reduce((s,i)=>s+Math.round(i.price*100)*i.qty,0)/100;
      return result;
    },{applyLocally:false}).then(result=>{if(result.committed&&index!==savedProducts)setTimeout(reconcileBillPrices,0);}).catch(()=>fl('fErr','Не удалось пересчитать открытый счёт. Проверьте соединение и обновите страницу.'))
      .finally(()=>pending.delete(order.id));
  }
}
