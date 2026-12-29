const {test,expect}=require('@playwright/test');
const {setup,staff,guest}=require('./spark-fixture.cjs');

test.afterEach(async({page})=>page.goto('about:blank'));
const today=()=>new Date().toLocaleDateString('en-CA');
const water={name:'Вода',qty:1,price:100,status:'done'};
const order=(table,sid,items)=>({table,sid,items,date:today(),createdAt:Date.now(),num:1,status:'done'});

test('rename rejects an occupied destination and moves only the selected visit to a free number',async({page})=>{
  const date=today(),open=sid=>({status:'open',sid,openedAt:Date.now()});
  const tables={[date+'_1']:{...open('a'),closedSessions:[{sid:'old',closedAt:1}]},[date+'_2']:open('b')};
  const env=await setup(page,{tables,orders:{a:order('1','a',{water}),b:order('2','b',{water}),old:order('1','old',{water})}});
  await staff(page);
  await page.evaluate(date=>doRenameTable(date,'1','a','2'),date);
  await expect(page.locator('#fErr')).toContainText('уже занят');
  expect(env.data().tables).toEqual(tables);
  await page.evaluate(date=>doRenameTable(date,'1','a','3'),date);
  expect(env.data().orders.a.table).toBe('3');
  expect(env.data().orders.old.table).toBe('1');
  expect(env.data().tables[date+'_1'].sid).toBe('old');
  expect(env.data().tables[date+'_3'].sid).toBe('a');
});

test('deleting previous guests leaves the current visit and the current order intact',async({page})=>{
  const date=today(),key=date+'_1';
  const meta={status:'open',sid:'active',openedAt:Date.now(),token:'same',closedSessions:[{sid:'old',closedAt:90}]};
  const active=order('1','active',{water});
  const env=await setup(page,{tables:{[key]:meta},orders:{old:order('1','old',{water}),active}});
  await staff(page);
  await page.evaluate(date=>{void deleteTable(date,'1','old');},date);
  await page.locator('#confirmOkBtn').click();
  await expect.poll(()=>env.data().orders.old).toBeUndefined();
  expect(env.data().orders.active).toEqual(active);
  expect(env.data().tables[key]).toEqual(meta);
  expect(env.data().menu2[0].items[0].stock).toBe(11);
});

test('removing corkage preserves other items, status and note of a mixed order',async({page})=>{
  const cork={name:'Пробковый сбор — Пиво / Лимонады / Напитки',qty:2,price:100,status:'done'};
  const tea={name:'Чай',qty:1,price:300,status:'new'};
  const mixed={...order('1','session',{water,cork,tea}),note:'Чай без сахара',status:'making'};
  const env=await setup(page,{orders:{mixed}});
  await staff(page);
  await page.evaluate(()=>openCorkagePicker('1'));
  const reduce=page.locator('[data-corkage-index="0"][data-corkage-delta="-1"]');
  await reduce.click();
  await reduce.click();
  await page.locator('#corkageConfirmBtn').click();
  await expect.poll(()=>env.data().orders.mixed.items.cork).toBeUndefined();
  expect(env.data().orders.mixed.items).toEqual({water:{...water,id:'water'},tea:{...tea,id:'tea'}});
  expect(env.data().orders.mixed).toMatchObject({note:mixed.note,status:'making'});
});

test('guest approves new prices for multiple items before the order is sent',async({page})=>{
  const env=await setup(page);await guest(page);
  await page.locator('[data-action=addItem]').first().click();
  await page.locator('[data-action=setCat][data-index="1"]').click();
  await page.locator('[data-action=addItem]').first().click();
  await page.locator('[data-action=toggleAddon][data-addon="Мята"]').click();
  await page.locator('#cartBar').click();
  await expect(page.locator('#cartGrand')).toHaveText('450 ₽');
  await page.evaluate(async()=>{
    window.__pauseMenuListener=true;
    await window.__remoteSet('menu2/0/items/0/price',150);
    await window.__remoteSet('menu2/1/items/0/price',350);
  });
  await page.locator('#placeBtn').click();
  await expect(page.locator('#conflictBox')).toContainText('Вода · 100 ₽ → 150 ₽');
  await expect(page.locator('#conflictBox')).toContainText('Сенча · 350 ₽ → 400 ₽');
  await expect(page.locator('#cartGrand')).toHaveText('550 ₽');
  expect(env.data().orders).toEqual({});
  await page.locator('#placeBtn').click();
  await expect(page.locator('#screen-confirm')).toHaveClass(/active/);
  expect(Object.values(env.data().orders)[0].total).toBe(550);
});

test('a replaced product with the same id cannot be ordered under its former name',async({page})=>{
  const env=await setup(page,{menu2:[{cat:'Напитки',items:[{id:'one',name:'Вода',price:100}]}]});
  await guest(page);
  await page.locator('[data-action=addItem]').first().click();
  await page.locator('#cartBar').click();
  await page.evaluate(()=>window.__remoteSet('menu2/0/items/0/name','Сок'));
  await page.locator('#placeBtn').click();
  await expect(page.locator('#conflictBox')).toContainText('«Вода» больше нет в меню');
  await expect(page.locator('#placeBtn')).toBeDisabled();
  expect(env.data().orders).toEqual({});
  await page.locator('[data-action=closeCart]').first().click();
  await page.locator('[data-action=addItem]').first().click();
  await page.locator('#cartBar').click();
  await expect(page.locator('#placeBtn')).toBeEnabled();
});

test('failed deletion leaves stock unchanged and a lost acknowledgement returns stock exactly once',async({page})=>{
  const one=order('1','session',{water:{...water,qty:2}});
  const env=await setup(page,{orders:{one}});
  await staff(page);
  async function remove(flag){
    await page.evaluate(flag=>{window[flag]=true;window.pendingDelete=delOrder('one');},flag);
    await page.locator('#confirmOkBtn').click();
    await page.evaluate(()=>window.pendingDelete);
  }
  await remove('__failOrder');
  await expect(page.locator('#fErr')).toContainText('Удаление не подтверждено');
  expect(env.data().orders.one).toEqual(one);
  expect(env.data().menu2[0].items[0].stock).toBe(10);
  await remove('__ackLostOrder');
  await expect(page.locator('#fOk')).toContainText('удалён');
  await page.evaluate(()=>delOrder('one'));
  expect(env.data().orders.one).toBeUndefined();
  expect(env.data().menu2[0].items[0].stock).toBe(12);
  expect(env.errors).toEqual([]);
});

for(const action of ['closeTable','deleteTable']){
  test(action+' refuses a new order arriving during confirmation',async({page})=>{
    const one=order('1','session',{water});
    const env=await setup(page,{orders:{one}});
    await staff(page);
    await page.evaluate(({action,date})=>{window.pendingVisit=window[action](date,'1','session');},{action,date:today()});
    await expect(page.locator('#confirmOkBtn')).toBeVisible();
    await page.evaluate(order=>window.__remoteSet('orders/late',order),{...one,num:2});
    await page.locator('#confirmOkBtn').click();
    await page.evaluate(()=>window.pendingVisit);
    expect(env.data().tables[today()+'_1'].status).toBe('open');
    expect(env.data().orders.one).toEqual(one);
    expect(env.data().orders.late.num).toBe(2);
    expect(env.data().menu2[0].items[0].stock).toBe(10);
  });
}

test('an outstanding drink from the previous visit is labelled in both queue views',async({page})=>{
  const previous=order('1','old',{w:{...water,status:'ready'}});
  await setup(page,{orders:{previous}});
  await staff(page);await page.evaluate(()=>sw('queue'));
  const list=page.locator('#qList');
  await expect(list).toContainText('Прошлое посещение');
  await expect(list.locator('[data-action=edit],[data-action=del]')).toHaveCount(0);
  await page.getByRole('button',{name:'По позициям',exact:true}).click();
  await expect(list.locator('.queue-position')).toContainText('Прошлое посещение');
});
