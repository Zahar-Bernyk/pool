// Run the real PIN, session and calendar routes with an isolated access log.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve,dirname}=require('node:path');
const {randomUUID}=require('node:crypto');
const ts=require('typescript');
const env={NODE_ENV:'production',VERCEL_ENV:'production',SUPABASE_SERVICE_ROLE_KEY:'x'.repeat(48),
  OPS_ACCESS_PIN:'111111',OPS_EDITOR_PIN:'222222',OPENAI_API_KEY:'fixture'};
const sessions=new Map(),writes=[],cache=new Map();
let req,cookie,unavailable=false,staff=null,limited=false,writeError=null;
const db={
  rpc(name,p) {
    if(name==='ops_role_pin_attempt') {
      if(limited||!p.p_role)return {data:limited?'limited':'denied'};
      sessions.set(p.p_session,{actor:p.p_actor,display_name:p.p_name,access_role:p.p_role});
      return {data:'allowed'};
    }
    assert.equal(name,'ops_apply_change');
    writes.push(p);
    return {abortSignal(signal){assert.ok(signal instanceof AbortSignal);return writeError?{error:{message:writeError}}:{data:'saved'}}};
  },
  from(table){
    const chain=function(){return this};
    if(table==='ops_access_log')return {
      select:chain,update(){this.revoke=true;return this},
      eq(k,id){assert.equal(k,'id');this.id=id;return this},
      is(k,v){assert.deepEqual([k,v],['revoked_at',null]);if(this.revoke)sessions.delete(this.id);return this},
      abortSignal(signal){assert.ok(signal instanceof AbortSignal);return this},
      maybeSingle(){return unavailable?{error:{message:'private'}}:{data:sessions.get(this.id)??null}},
    };
    assert.ok(['ops_entries','ops_rooms','room_bookings'].includes(table));
    const data=table==='ops_entries'?[{kind:'booking',guests:['PRIVATE'],note:'PRIVATE'}]:[];
    return {data,select:chain,eq:chain,order:chain,lt:chain,filter:chain};
  },
};
const mocks={
  'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>db},
  'next/headers':{headers:()=>req.headers,cookies:()=>({get:k=>k==='__Host-ops-staff'&&cookie?{value:cookie}:undefined})},
  '@/lib/reservations/auth':{journalStaff:()=>staff,journalActor:email=>email},
  '@/lib/ops/notifications':{notifyCalendarChange(){},notifyCalendarBatch(){}},
};
function load(file) {
  if(cache.has(file))return cache.get(file);
  function localRequire(id) {
    if(Object.hasOwn(mocks,id))return mocks[id];
    if(id.startsWith('@/'))return load(resolve(__dirname,'..',id.slice(2)+'.ts'));
    if(id.startsWith('.'))return load(resolve(dirname(file),id+'.ts'));
    return require(id);
  }
  const {outputText}=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  const out={};
  new Function('exports','require','process',outputText)(out,localRequire,{env});
  cache.set(file,out);
  return out;
}
const pin=load(resolve(__dirname,'../lib/ops/pin.ts'));
const route=load(resolve(__dirname,'../app/api/ops/route.ts'));
const access=load(resolve(__dirname,'../app/api/ops/access/route.ts'));
const batch=load(resolve(__dirname,'../app/api/ops/batch/route.ts'));
const host=pin.opsHost, path='/api/ops', journal='/api/reservations/calendar';
const displayName="Мар'яна Гарна",actor={'X-Ops-Editor':encodeURIComponent(displayName),'X-Ops-Role':'editor'};
const login={action:'unlock',firstName:'  Марʼяна ',lastName:'Гарна',pin:env.OPS_EDITOR_PIN};
const change={action:'cancel',id:randomUUID(),version:1},save={hotel:'manor',requestId:randomUUID(),change};
async function check(status,body,headers={},url=path) {
  const method=body?'POST':'GET',origin='https://'+host;
  const handler=url===path+'/access'?access:url===path+'/batch'?batch:route;
  req=new Request(origin+url+'?hotel=manor&month=2026-12',{method,body:JSON.stringify(body),
    headers:{host,origin,'content-type':'application/json','x-vercel-forwarded-for':'192.0.2.1',...headers}});
  const response=await handler[method](req);
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  const next=response.cookies.get(pin.pinCookie);
  if(next) {
    assert.ok(next.httpOnly&&next.secure&&next.sameSite==='strict'&&next.path==='/');
    assert.equal(next.maxAge,body.action==='logout'?0:pin.pinLifetime);
    cookie=next.value;
  }
  return response.json();
}
(async()=>{
  await check(401,save,actor);
  await check(403,{...login,pin:'000000'},{},path+'/access');
  limited=true;await check(429,login,{},path+'/access');limited=false;
  assert.equal(cookie,undefined);
  assert.deepEqual(await check(200,login,{},path+'/access'),{ok:true,displayName,role:'editor'});
  const valid=cookie,id=pin.verifyOpsPin(valid);
  assert.ok(sessions.has(id));
  cookie=pin.issueOpsPin(id,Math.floor(Date.now()/1000)-pin.pinLifetime);
  await check(401,save,actor);
  cookie=valid.slice(0,-5)+'x';
  await check(401,save,actor);
  cookie=valid;
  await check(401,save,{host:'example.test'});
  await check(400,save,{origin:'https://example.test'});
  await check(400,save,{'sec-fetch-site':'cross-site'});
  await check(401,save,{...actor,'X-Ops-Editor':'someone-else'});
  await check(401,undefined,{...actor,'X-Ops-Role':'viewer'});
  unavailable=true;
  await check(503,undefined,actor);await check(503,save,actor);await check(503,save,actor,path+'/batch');
  unavailable=false;
  const data=await check(200,undefined,actor);
  assert.deepEqual(data.session,{displayName,role:'editor'});
  assert.equal(data.aiEnabled,true);
  assert.equal(writes.length,0);
  writeError='OPS_STALE';assert.equal((await check(409,save,actor)).code,'OPS_STALE');
  writeError='private';assert.equal((await check(503,save,actor)).code,'UNKNOWN_SAVE');
  writeError=null;
  await check(200,save,actor);
  await check(200,save); // Existing clients can replay the same request key.
  assert.deepEqual(writes.at(-1),{p_actor:pin.opsActorId(displayName),p_id:save.requestId,p_change:change,p_hotel:'manor'});
  assert.deepEqual(writes.at(-1),writes.at(-2));
  const edit={...change,action:'edit',id:randomUUID(),room:43,check_in:'2026-12-14',check_out:'2026-12-21',
    guests:['Гість Тестовий'],sharing:'private',reopen:false,note:''};
  await check(200,{hotel:'manor',requestId:randomUUID(),change:edit},actor);
  assert.deepEqual(writes.at(-1).p_change,edit);
  assert.deepEqual(await check(200,{action:'logout'},{},path+'/access'),{ok:true});
  assert.equal(cookie,'');
  cookie=valid;await check(401,save,actor);
  assert.equal((await check(200,{...login,pin:env.OPS_ACCESS_PIN},{},path+'/access')).role,'viewer');
  await check(401,save,actor);await check(403,save);
  await check(401,save,actor,journal); // A PIN cannot open staff routes.
  staff={email:'staff@example.test',fullName:displayName,role:'admin'};
  assert.doesNotMatch(JSON.stringify(await check(200,undefined,{},journal)),/PRIVATE/);
  await check(403,save,{},journal);
  staff.role='superadmin';
  assert.deepEqual((await check(200,undefined,actor,journal)).session,data.session);
  staff.fullName='Інша Особа';
  await check(401,save,actor,journal);
  assert.equal(writes.length,5);
  console.log('Calendar PIN expiry, outage, tab identity, stale saves, replay keys and role checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
