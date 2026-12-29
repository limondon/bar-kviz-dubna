export function isHookahCategory(category){
  return /(?:^|\s)кальяны?(?:\s|$)/iu.test(category?.cat||'');
}

export function isBillOnlyItem(item){
  return item.billOnly===true||/^(?:кальян|пробковый сбор)(?:\s|$)/iu.test(String(item.name||'').trim());
}
