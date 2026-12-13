const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve,dirname} = require('node:path');
const ts = require('typescript');
const {createClient} = require('@supabase/supabase-js');

// Exercise the real handler, staff authorization, input parser and PostgREST builder offline.
const env = {VERCEL_ENV:'production',SUPABASE_SERVICE_ROLE_KEY:'synthetic-shift-key'.repeat(3)};
const now = Date.parse('2026-12-12T22:10:00.789Z'); // 13 Dec in Kyiv
let timestamp = now;
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [timestamp])); }
  static now() { return timestamp; }
}
const day = '2026-12-13', email = 'employee@example.test', token = 'a1'.repeat(32);
const staff = {email,role:'admin',active:true};
const device = {token,staff_email:email,updated_at:now,shift_digest:true,shift_alerts:false};
const snapshot = {
  day,through:'2026-12-15',events:2,
  hotels:[{hotel:'manor',free:3,total:15,arrivals:2,departures:4}],
  findings:[{id:'fixture',day,priority:'urgent',title:'Перевірка',detail:'Збіг дат',destination:'events'}],
};
let req, fail, fixtureError, run, allowed = true, slot = true;
const calls = [], checks = [], adviceInputs = [], limits = [];
async function fixture(url,opts) {
  const {pathname,searchParams:q} = new URL(url);
  const table = pathname.split('/').at(-1);
  const body = opts.body && JSON.parse(opts.body);
  if (table === 'staff_roles') return Response.json(q.get('email')==='eq.'+email ? [staff] : []);
  calls.push(table);
  if (fail === table) return Response.json({message:'PRIVATE'},{status:400});
  if (table === 'ops_take_ai_slot') {
    assert.equal(opts.method,'POST');
    assert.deepEqual(body,{p_actor:journalActor(email)});
    return Response.json(slot);
  }
  if (table === 'pm_shift_runs') {
    assert.equal(opts.method,'GET');
    assert.deepEqual(Object.fromEntries(q),{
      select:'finished_at',kind:'eq.scan',status:'eq.ok',order:'finished_at.desc',limit:'1',
    });
    return Response.json(run ? [{finished_at:run}] : []);
  }
  assert.equal(table,'ops_push_devices');
  assert.equal(q.get('select'),'shift_alerts,shift_digest');
  assert.equal(q.get('updated_at'),'gte.'+new Date(now-90*86400000).toISOString());
  if (q.get('token') !== 'eq.'+device.token || q.get('staff_email') !== 'eq.'+device.staff_email ||
      device.updated_at < now-90*86400000) return Response.json([]);
  if (opts.method === 'PATCH') {
    assert.deepEqual(Object.keys(body).sort(),['shift_alerts','shift_digest']);
    Object.assign(device,body);
  } else assert.equal(opts.method,'GET');
  return Response.json([{shift_digest:device.shift_digest,shift_alerts:device.shift_alerts}]);
}
const db = createClient('https://fixture.invalid','fixture',{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async(...args)=>{
    // PostgREST wraps fetch errors. Keep fixture assertions visible even on expected failures.
    try { return await fixture(...args); }
    catch (e) { fixtureError=e; return Response.json({message:'PRIVATE'},{status:400}); }
  }},
});
db.auth.getUser=async value=>({data:{user:value==='mobile-staff'?{email:email.toUpperCase()}:null}});
const mocks = {
  'server-only':{},'next/server':{NextResponse:Response},'next/headers':{headers:()=>req.headers},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>{throw Error('Unexpected cookie fallback');}},
  '@/lib/rate-limit':{allow:(...args)=>{limits.push(args);return allowed;}},
  '@/lib/ops/shift-check':{checkShift:async(date,orders)=>{
    checks.push([date,orders]);
    if (fail==='check') throw Error('PRIVATE');
    if (fail==='midnight') timestamp+=86400000;
    return orders ? {...snapshot,orders:7} : snapshot;
  }},
  '@/lib/ops/shift-advice':{shiftAdvice:async data=>{
    adviceInputs.push(data);
    if (fail==='model') throw Error('PRIVATE');
    return 'Звірте час подій.';
  }},
};
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  function localRequire(name) {
    if (Object.hasOwn(mocks,name)) return mocks[name];
    if (name.startsWith('@/')) return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if (name.startsWith('.')) return load(resolve(dirname(file),name+'.ts'));
    return require(name);
  }
  const js=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const exports={};
  new Function('exports','require','process','Date','fetch',js)(exports,localRequire,{env},Clock,()=>{throw Error('No network');});
  cache.set(file,exports);
  return exports;
}
const {POST}=load(resolve(__dirname,'../app/api/reservations/shift/route.ts'));
const {journalHost:host}=load(resolve(__dirname,'../lib/reservations/types.ts'));
const {journalActor}=load(resolve(__dirname,'../lib/reservations/auth.ts'));
const origin='https://'+host;
async function post(status,input,headers={}) {
  req=new Request(origin+'/api/reservations/shift',{method:'POST',
    headers:{host,origin,authorization:'Bearer mobile-staff','content-type':'application/json',...headers},
    body:typeof input==='string'?input:JSON.stringify(input),
  });
  const response=await POST(req);
  if (fixtureError) throw fixtureError;
  assert.equal(response.status,status,JSON.stringify(input));
  assert.match(response.headers.get('cache-control'),/no-store/);
  const value=await response.json();
  assert.doesNotMatch(JSON.stringify(value),/PRIVATE|@example|mobile-staff|synthetic-shift|a1a1a1a1/i);
  if (status!==200) assert.deepEqual(Object.keys(value),['error']);
  return value;
}
(async()=>{
  const check={action:'check'}, advice={action:'advice',token};
  const change={action:'preferences',token,digest:false,alerts:true};
  await post(404,check,{host:'wrong.test'});
  await post(403,check,{origin:'http://'+host});
  await post(401,check,{authorization:'',cookie:'staff=valid'});
  await post(401,check,{authorization:'Bearer invalid'});
  staff.active=false; await post(401,advice); staff.active=true;
  staff.role='guest'; await post(401,change); staff.role='admin';
  await post(400,check,{'sec-fetch-site':'cross-site'});
  await post(400,check,{'content-type':'text/plain'});
  for (const input of ['{',' '.repeat(1025)+JSON.stringify(check),[],{}, {action:'other'},
    {...check,role:'superadmin'},{...advice,digest:true},{...change,alerts:1},{...change,digest:undefined},
    {...change,token:undefined},{...change,staff_email:email}]) await post(400,input);
  for (const bad of [null,42,'a'.repeat(31),'b'.repeat(201),token.toUpperCase(),'z'.repeat(64)])
    await post(400,{...check,token:bad});
  assert.deepEqual(limits,[]);
  allowed=false; await post(429,advice); allowed=true;
  assert.deepEqual(limits,[['shift:'+journalActor(email),60]]);
  assert.deepEqual(calls,[]);
  slot=false; await post(429,advice); slot=true;
  fail='ops_take_ai_slot'; await post(503,advice); fail=undefined;
  assert.deepEqual(calls.splice(0),['ops_take_ai_slot','ops_take_ai_slot']);
  assert.deepEqual(checks,[]);

  const base={...snapshot,checkedAt:Math.floor(now/1000),lastRun:null};
  assert.deepEqual(await post(200,check),base);
  assert.deepEqual(checks,[[day,false]]);
  run='2026-12-12T22:05:00.522Z';
  base.lastRun=Math.floor(Date.parse(run)/1000);
  assert.deepEqual(await post(200,{...check,token}),{...base,preferences:{alerts:false,digest:true}});
  const wrong={...change,token:'bb'.repeat(32)};
  await post(403,wrong);
  device.staff_email='other@example.test';
  await post(403,change);
  assert.deepEqual(await post(200,{...check,token}),base);
  device.staff_email=email;
  device.updated_at=now-91*86400000; await post(403,change); device.updated_at=now;
  assert.deepEqual([device.shift_alerts,device.shift_digest],[false,true]);
  const updated={...base,preferences:{alerts:true,digest:false}};
  assert.deepEqual(await post(200,change),updated);
  assert.deepEqual(await post(200,{...check,token}),updated);
  assert.ok(!calls.includes('ops_take_ai_slot'));
  assert.deepEqual(adviceInputs,[]);

  fail='model';
  assert.deepEqual(await post(200,advice),updated);
  fail=undefined; staff.role='superadmin';
  assert.deepEqual(await post(200,advice),{...updated,orders:7,advice:'Звірте час подій.'});
  assert.deepEqual(adviceInputs,[snapshot,{...snapshot,orders:7}]);
  assert.deepEqual(checks.at(-1),[day,true]);
  assert.equal(calls.filter(t=>t==='ops_take_ai_slot').length,2);
  for (fail of ['pm_shift_runs','ops_push_devices','check','midnight']) await post(503,advice);
  assert.equal(adviceInputs.length,2);
  console.log('Shift API fixtures passed: staff, role, privacy, device ownership, preferences, quotas, AI fallback, Kyiv rollover and unavailable checks.');
})().catch(e=>{console.error(e);process.exitCode=1;});
