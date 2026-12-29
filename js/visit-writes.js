import{db,ref,get,push,update,increment}from'./firebase.js';
import{staffStockWrites}from'./stock.js';
import{S}from'./state.js';

export const visitChanged='Посещение изменилось. Проверьте состав стола и повторите действие.';

export function activeVisit(meta,sid){
  return !meta||(meta.status==='open'&&(meta.sid||'default')===(sid||'default'));
}

// Firebase checks the previous visit, order versions and stock paths in the
// same write. An acknowledgement can be lost even after the commit succeeds.
export async function commitVisitChange({key,meta,orders,writes,destination,stock=[],touch=true}){
  if(stock.length&&!S.BUILTIN_MENU_LIVE.length)throw Error('Дождитесь загрузки меню и остатков.');
  const {writes:stockWrites,stockRows}=staffStockWrites(stock,increment);
  const id=push(ref(db,'config/tableChanges')).key;
  const receipt='config/tableChanges/'+id;
  const orderChecks={};
  for(const [orderId,order] of orders){
    orderChecks[orderId]={date:order.date,table:order.table,sid:order.sid||'default',revision:order.revision||''};
  }
  const check={source:key,status:meta?.status||'missing',sid:meta?.sid||'default',openedAt:meta?.openedAt||0,
    billRevision:meta?.billRevision||'',orderChecks,stockRows};
  if(destination)check.destination=destination;
  if(touch&&meta)writes['tables/'+key+'/billRevision']=id;
  try{
    await update(ref(db),{...writes,...stockWrites,[receipt]:check});
  }catch(error){
    if((await get(ref(db,receipt))).exists())return;
    console.error('visit write',error);
    const current=(await get(ref(db,'tables/'+key))).val();
    if((current?.status||'missing')!==check.status||(current?.sid||'default')!==check.sid||
      (current?.openedAt||0)!==check.openedAt||(current?.billRevision||'')!==check.billRevision)throw Error(visitChanged);
    throw Error('Запись отклонена. Обновите данные и проверьте заказ и остатки.');
  }
}
