// Run from the repository root with node tests/visit-rules.cjs.
// Set DATABASE_EMULATOR_JAR and JAVA_HOME to use a different local runtime.
const path=require('node:path');
const fs=require('node:fs'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const base='http://127.0.0.1:9089',ns='demo-visit-'+Date.now();
const claims={iss:'https://securetoken.google.com/'+ns,aud:ns,sub:'staff',user_id:'staff',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,email:'manager@1708.local',firebase:{sign_in_provider:'password'}};
const guestClaims={...claims,sub:'guest',user_id:'guest',email:undefined,firebase:{sign_in_provider:'anonymous'}};
const token=[{alg:'none',typ:'JWT'},claims].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')+'.';
const guestToken=[{alg:'none',typ:'JWT'},guestClaims].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')+'.';
async function request(path,method,body,staff=false){
  const response=await fetch(base+path+'.json?ns='+ns+(staff?'&auth='+(staff==='guest'?guestToken:token):''),{method,headers:staff?{}:{Authorization:'Bearer owner'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}
(async()=>{
  const jar=process.env.DATABASE_EMULATOR_JAR||'.local-tools/emulators/firebase-database-emulator-v4.11.2.jar';
  const runtime=process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin','java'):'.local-tools/runtime/jdk-21.0.12.1+1/bin/java.exe';
  assert.ok(fs.existsSync(jar),'Set DATABASE_EMULATOR_JAR to the local Firebase Database emulator jar');
  const java=spawn(runtime,['-jar',jar,'--host','127.0.0.1','--port','9089'],{windowsHide:true,stdio:'ignore'});
  try{
    for(let i=0;i<100;i++){
      assert.equal(java.exitCode,null,'Local emulator failed to start');
      try{await request('/','GET');break;}catch{await new Promise(resolve=>setTimeout(resolve,200));}
    }
    const rules=await request('/.settings/rules','PUT',JSON.parse(fs.readFileSync('database.rules.json')));
    assert.equal(rules.status,200,JSON.stringify(rules.body));
    const date='2026-12-14',from=date+'_1',to=date+'_2',other=date+'_3';
    const meta={sid:'open',status:'open',openedAt:100,billRevision:''};
    const orders={one:{date,table:1,revision:'',sid:'open'},history:{date,table:1,revision:'',sid:'past'}};
    await request('/','PUT',{tables:{[from]:meta,[to]:{sid:'other',status:'open'}},orders,
      menu2:{0:{items:{0:{name:'Tea',price:100,options:['Mint + 25']}}}}});
    const rename=(dest)=>request('/','PATCH',{
      ['tables/'+from]:null,['tables/'+dest]:meta,'orders/one/table':dest.slice(-1),
      'config/tableChanges/rename':{source:from,destination:dest,...meta,orderChecks:{one:orders.one}}
    },true);
    assert.equal((await rename(to)).status,401);
    assert.deepEqual((await request('/tables/'+from,'GET')).body,meta);
    assert.equal((await rename(other)).status,200);
    assert.equal((await request('/orders/one/table','GET')).body,'3');
    assert.equal((await request('/orders/history/table','GET')).body,1);
    const staleRemoval={'orders/one':null,'config/tableChanges/stale':{source:from,...meta,orderChecks:{one:orders.one}}};
    assert.equal((await request('/','PATCH',staleRemoval,true)).status,401);
    const visitRemoval={'orders/history':null,'config/tableChanges/previous':{source:from,status:'missing',sid:'default',openedAt:0,billRevision:'',orderChecks:{history:orders.history}}};
    assert.equal((await request('/','PATCH',visitRemoval,true)).status,200);
    assert.equal((await request('/orders/one/table','GET')).body,'3');
    // Guest pages loaded before the rollout send the original, smaller receipt.
    const oldPage=id=>request('/','PATCH',{
      ['orders/'+id]:{source:'guest',status:'new',createdByUid:'guest',date,table:3,sid:'open'},
      ['guestReceipts/guest/'+id]:{orderId:id,table:'3',orderNum:1,createdAt:100}
    },'guest');
    assert.equal((await oldPage('legacy')).status,Date.now()<1798686000000?200:401);
    const order=(price,option)=>request('/','PATCH',{
      ['tables/'+other+'/billRevision']:'newGuest',
      'orders/newGuest':{source:'guest',status:'new',createdByUid:'guest',date,table:3,sid:'open'},
      'guestReceipts/guest/newGuest':{orderId:'newGuest',tableKey:other,sid:'open',orderNum:1,table:'3',createdAt:100,
        menuPrices:[{category:'0',item:'0',name:'Tea',price,optionIndex:'0',option}]}
    },'guest');
    assert.equal((await order(90,'Mint + 25')).status,401);
    assert.equal((await order(100,'Mint + 15')).status,401);
    await request('/quiz_tokens/_settings','PUT',{enabled:false});
    assert.equal((await order(100,'Mint + 25')).status,401);
    await request('/quiz_tokens/_settings','PUT',{enabled:true});
    assert.equal((await request('/orders/newGuest','GET')).body,null);
    assert.equal((await order(100,'Mint + 25')).status,200);
    const change={source:other,status:'open',sid:'open',openedAt:100,billRevision:'newGuest',
      orderChecks:{one:{date,table:'3',sid:'open',revision:''}},
      stockRows:[{category:'0',item:'0',name:'Tea'}]};
    const stock= '/menu2/0/items/0/stock';
    await request(stock,'PUT',3);
    const remove=id=>request('/','PATCH',{
      'orders/one':null,[stock.slice(1)]:{'.sv':{increment:2}},['config/tableChanges/'+id]:change
    },true);
    const staleRename={...change,billRevision:'',destination:from};
    assert.equal((await request('/','PATCH',{['tables/'+other]:null,['tables/'+from]:meta,'orders/one/table':1,'config/tableChanges/race':staleRename},true)).status,401);
    await request('/orders/one/revision','PUT','updated');
    assert.equal((await remove('staleDelete')).status,401);
    assert.equal((await request(stock,'GET')).body,3);
    change.orderChecks.one.revision='updated';
    change.stockRows[0].name='Old';
    assert.equal((await remove('wrongProduct')).status,401);
    change.stockRows[0].name='Tea';
    const attempts=await Promise.all([remove('delete1'),remove('delete2')]);
    assert.deepEqual(attempts.map(x=>x.status).sort(),[200,401]);
    assert.equal((await request(stock,'GET')).body,5);
    assert.equal((await request('/orders/one','GET')).body,null);
    assert.equal((await request('/tables/'+other+'/billRevision','PUT','fake','guest')).status,401);
    const settlement={closedAt:200,lines:[{name:'Tea',qty:1,price:125}]};
    const close=revision=>request('/','PATCH',{
      ['tables/'+other+'/status']:'closed',['tables/'+other+'/closedAt']:200,
      ['tables/'+other+'/billRevision']:'paid','orders/newGuest/settlement':settlement,
      'config/tableChanges/paid':{...change,billRevision:revision,stockRows:[],
        orderChecks:{newGuest:{date,table:3,sid:'open',revision:''}}}
    },true);
    assert.equal((await close('outdated')).status,401);
    assert.equal((await request('/orders/newGuest/settlement','GET')).body,null);
    assert.equal((await request('/tables/'+other+'/status','GET')).body,'open');
    assert.equal((await close('newGuest')).status,200);
    assert.deepEqual((await request('/orders/newGuest/settlement','GET')).body,settlement);
    assert.equal((await request('/tables/'+other+'/status','GET')).body,'closed');
    assert.equal((await oldPage('tooLate')).status,401);
    // Two devices order the last unit. The losing write must leave no order or receipt.
    await request('/tables/'+from,'PUT',meta);
    await request(stock,'PUT',1);
    const buyLast=id=>request('/','PATCH',{
      ['tables/'+from+'/billRevision']:id,
      ['orders/'+id]:{source:'guest',status:'new',createdByUid:'guest',date,table:1,sid:'open'},
      ['guestReceipts/guest/'+id]:{orderId:id,tableKey:from,sid:'open',orderNum:2,table:'1',createdAt:100,
        menuPrices:[{category:'0',item:'0',name:'Tea',price:100}]},
      [stock.slice(1)]:{'.sv':{increment:-1}}
    },'guest');
    const ids=['phoneA','phoneB'];
    const attemptsToBuy=await Promise.all(ids.map(buyLast));
    assert.deepEqual(attemptsToBuy.map(x=>x.status).sort(),[200,401]);
    const loser=ids[attemptsToBuy.findIndex(x=>x.status===401)];
    assert.equal((await request('/orders/'+loser,'GET')).body,null);
    assert.equal((await request('/guestReceipts/guest/'+loser,'GET')).body,null);
    assert.equal((await request(stock,'GET')).body,0);
    console.log('Verified concurrent last unit, disabled QR and old guest pages');
    console.log('Verified atomic settlement and rejection of a stale payment');
    console.log('Verified stale rename after guest order, version conflicts, duplicate removal and stock identity');
    console.log('Verified occupied target, stale table write, historical deletion and atomic price checks');
  }finally{java.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
