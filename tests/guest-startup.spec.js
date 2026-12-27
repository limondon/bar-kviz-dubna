const {test,expect}=require('@playwright/test');
const {setup,guest}=require('./spark-fixture.cjs');

test('retry remains usable when the guest module cannot load',async({page})=>{
  await setup(page);
  await page.route('**/js/guest.js',route=>route.abort());
  await page.goto('https://bar.test/guest.html?table=1&token=test-token');
  await page.locator('#loadingRetry').click({timeout:12000});
  await expect(page).toHaveURL(/table=1&token=test-token&connection=https$/);
});

test('HTTPS retry starts on long polling and opens the same table',async({page})=>{
  const env=await setup(page);
  await page.goto('https://bar.test/guest.html?table=1&token=test-token&connection=https');
  await expect(page.locator('[data-action=addItem]').first()).toBeVisible();
  expect(await page.evaluate(()=>window.__longPollingFallbacks)).toBe(1);
  expect(env.data().orders).toEqual({});
});

test('startup waits for connection without a false offline warning and falls back before 30 seconds',async({page})=>{
  const env=await setup(page);
  await page.addInitScript(()=>{window.__connected=false;window.__databaseReady=false;});
  await page.goto('https://bar.test/guest.html?table=1&token=test-token');
  await expect(page.locator('#screen-loading')).toBeVisible();
  await expect(page.locator('#offlineBanner')).toBeHidden();
  await expect(page.locator('#app')).toBeHidden();
  await expect(page.locator('[data-action=addItem]').first()).toBeVisible({timeout:3800});
  expect(await page.evaluate(()=>window.__longPollingFallbacks)).toBe(1);
  await expect(page.locator('#offlineBanner')).toBeHidden();
  expect(env.data().orders).toEqual({});expect(env.errors).toEqual([]);
});

test('guest starts independent access, table and menu reads together',async({page})=>{
  const env=await setup(page);
  await page.addInitScript(()=>{window.__waitForParallelBoot=true;});
  await guest(page);
  expect(await page.evaluate(()=>window.__parallelBootReleased)).toBe(true);
  expect(await page.evaluate(()=>[window.__menuReads||0,window.__menuListeners])).toEqual([0,1]);
  expect(await page.evaluate(()=>window.__longPollingFallbacks||0)).toBe(0);
  expect(env.data().orders).toEqual({});expect(env.errors).toEqual([]);
});

test('a successful HTTPS fallback is reused on a second scan, but access is checked again',async({page})=>{
  const env=await setup(page);
  await page.goto('https://bar.test/guest.html?table=1&token=test-token&connection=https');
  await expect(page.locator('#app')).toBeVisible();
  await page.evaluate(()=>window.__remoteSet('quiz_tokens/_settings',{enabled:false}));
  await page.goto('https://bar.test/guest.html?table=1&token=test-token');
  await expect(page.locator('#invalidTitle')).toHaveText('QR-заказы сейчас выключены');
  await expect(page.locator('#app')).toBeHidden();
  expect(await page.evaluate(()=>window.__longPollingFallbacks)).toBe(1);
  expect(env.data().orders).toEqual({});expect(env.errors).toEqual([]);
});

test('packaged guest starts on the site without loading the Firebase CDN',async({page})=>{
  const {guestBundle}=require('../scripts/build-spark.cjs');
  const bundle=guestBundle();
  const requests=[];
  const env=await setup(page);
  await page.route('**/js/guest.js',route=>route.fulfill({contentType:'text/javascript',body:Buffer.from(bundle)}));
  await page.route('https://www.gstatic.com/**',route=>{requests.push(route.request().url());return route.abort();});
  await page.goto('https://bar.test/guest.html');
  await expect(page.locator('#screen-invalid')).toBeVisible();
  let authCalls=0;
  await page.route('https://identitytoolkit.googleapis.com/**',route=>{
    authCalls++;
    return route.fulfill({status:403,headers:{'access-control-allow-origin':'*'},json:{error:{message:'OPERATION_NOT_ALLOWED'}}});
  });
  await page.goto('https://bar.test/guest.html?table=1&token=test-token');
  await expect(page.locator('#invalidTitle')).toHaveText('Не удалось проверить доступ');
  expect(authCalls).toBeGreaterThan(0);
  expect(requests).toEqual([]);expect(env.errors).toEqual([]);
});

test('a first scan on older phones can join a table without randomUUID',async({page})=>{
  const env=await setup(page,{tables:{}});
  await page.goto('https://bar.test/guest.html');
  await page.evaluate(()=>window.__remoteSet('quiz_tokens',{_settings:{enabled:true},'test-token':{permanent:true,table:1}}));
  await page.addInitScript(()=>Object.defineProperty(crypto,'randomUUID',{value:undefined}));
  await guest(page);
  expect(Object.values(env.data().tables)).toMatchObject([{status:'open',tNum:'1',sid:expect.any(String)}]);
  expect(env.data().orders).toEqual({});expect(env.errors).toEqual([]);
});
