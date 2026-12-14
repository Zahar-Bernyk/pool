// Run the real host, session, role, agenda and input gates with offline fixtures.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve,dirname} = require('node:path');
const ts = require('typescript');

const host='pidgoretskyymaietok.com', email='desk@example.test';
const env={VERCEL_ENV:'production',SUPABASE_SERVICE_ROLE_KEY:'desk-fixture'};
const member={email,active:true,role:'superadmin'};
const day='2026-12-14';
let req, session=email, cookie, allowed=true, quota={data:true}, failure, now=day;
const limits=[], scans=[], slots=[], advice=[];
const stay={hotel:'manor',check_in:day,check_out:'2026-12-15',kind:'booking',sharing:'private',guests:['PRIVATE']};
const fixtures={
  ops_rooms:[23,22,21,901].map(number=>({hotel:'manor',number,capacity:2})).concat({hotel:'opal',number:1,capacity:1}),
  ops_entries:[{...stay,id:'PRIVATE-a',room:21},{...stay,id:'PRIVATE-b',room:21},
    {...stay,id:'PRIVATE-c',room:22,kind:'closed',guests:[]},
    {...stay,id:'PRIVATE-d',room:23,check_in:'2026-12-11',check_out:day}],
  room_bookings:[{...stay,id:'PRIVATE-hold',room:901,paid:false,manual:false,guests:1}],
  event_bookings:[],reservation_orders:[1,2,3,4],
};
const db={
  auth:{getUser:async token=>({data:{user:token==='mobile-token'?{email}:null}})},
  from(table) {
    if(Object.hasOwn(fixtures,table)) {
      const data=fixtures[table], chain=function(){return this};
      return {data,count:data.length,select:chain,eq:chain,gte:chain,lte:chain,or:chain,in:chain};
    }
    assert.equal(table,'staff_roles');
    return {select(){return this},eq(k,v){this.match=k==='email'&&v===email;return this},
      async maybeSingle(){return {data:this.match?member:null}}};
  },
  rpc:async(...args)=>{slots.push(args);return quota},
};
const mocks={
  'server-only':{},'next/server':{NextResponse:Response},'./pin':{},
  'next/headers':{headers:()=>req.headers,cookies:()=>({get:key=>key===mobileCookie&&cookie?{value:cookie}:undefined})},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>({auth:{getUser:async()=>({data:{user:session?{email:session}:null}})}})},
  '@/lib/rate-limit':{allow:(...args)=>{limits.push(args);return allowed}},
  '@/lib/ops/types':{todayKyiv:()=>now},
  '@/lib/room-booking-service':{ROOM_HOLD_MINUTES:15},
  '@/lib/events/filter':{VENUES:[]},
  '@/lib/ops/shift-check':{async checkShift(date,full,map) {
    scans.push([date,full,map]);
    if(failure==='scan')throw Error('PRIVATE');
    if(failure==='midnight')now='2026-12-15';
    return checkShift(date,full,map);
  }},
  '@/lib/ops/shift-advice':{async shiftAdvice(report){
    advice.push(report);
    if(failure==='model')throw Error('PRIVATE');
    return 'Звірте час подій.';
  }},
};
const cache=new Map();
function load(file) {
  if(cache.has(file))return cache.get(file);
  function localRequire(id){
    if(Object.hasOwn(mocks,id))return mocks[id];
    if(id.startsWith('@/'))return load(resolve(__dirname,'..',id.slice(2)+'.ts'));
    if(id.startsWith('.'))return load(resolve(dirname(file),id+'.ts'));
    return require(id);
  }
  const {outputText}=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  const out={};
  new Function('exports','require','process','fetch',outputText)(out,localRequire,{env},()=>{throw Error('Unexpected network request')});
  cache.set(file,out);
  return out;
}
const {checkShift}=load(resolve(__dirname,'../lib/ops/shift-check.ts'));
const {GET,POST}=load(resolve(__dirname,'../app/api/reservations/overview/route.ts'));
const {journalActor,journalStaff,journalHostAllowed,mobileCookie}=load(resolve(__dirname,'../lib/reservations/auth.ts'));
const {isAdminEmail}=load(resolve(__dirname,'../lib/supabase/admin-access.ts'));
const {journalHost}=load(resolve(__dirname,'../lib/reservations/types.ts'));
const {getCalendarUser}=load(resolve(__dirname,'../lib/ops/server.ts'));
const actor=journalActor(email);
function request({domain=host,suffix='/overview',method='GET',headers={},body}={}){
  const base='https://'+domain;
  req=new Request(base+'/api/reservations'+suffix,{method,body,
    headers:{host:domain,...(method==='POST'?{origin:base,'content-type':'application/json'}:{}),...headers}});
  return req;
}
async function check(status,input,options={}) {
  const post=input!==undefined;
  const res=await (post?POST:GET)(request({method:post?'POST':'GET',body:post?JSON.stringify(input):undefined,...options}));
  assert.equal(res.status,status);
  assert.match(res.headers.get('cache-control'),/private, no-store/);
  const data=await res.json();
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|@example|mobile-token|desk-fixture/i);
  if(status!==200)assert.deepEqual(Object.keys(data),['error']);
  return data;
}

(async()=>{
  assert.equal(isAdminEmail(email),true);
  env.ADMIN_EMAILS='  , TEAM@example.test , DESK@EXAMPLE.TEST, ';
  assert.equal(isAdminEmail(email),true);
  assert.equal(isAdminEmail('person@example.test'),false);
  for(const suffix of ['','/overview','/calendar?hotel=opal','/calendar/ai','/calendar/batch',
      '/calendar/plan','/events','/ai','/voice-note']){
    assert.equal((await journalStaff(request({suffix})))?.email,email);
  }
  assert.equal(journalHostAllowed(),false);
  assert.equal(await journalStaff(),null);
  for(const suffix of ['/mobile','/mobile-booking','/shift','/shift/run','/calendar/voice',
      '/calendar/plan/other','/transcribe','/devices','/widget','/session']){
    assert.equal(await journalStaff(request({suffix})),null,suffix);
  }
  const action={action:'advice'};
  await check(401,undefined,{domain:'other.'+host});
  await check(401,undefined,{domain:'ops-forclients.'+host});
  await check(401,undefined,{headers:{authorization:'Bearer mobile-token'}});
  await check(401,undefined,{headers:{origin:'https://'+journalHost}});
  await check(401,undefined,{headers:{'sec-fetch-site':'cross-site'}});
  await check(401,action,{headers:{'sec-fetch-site':'same-site'}});
  await check(401,action,{headers:{origin:'http://'+host}});
  await check(401,action,{headers:{origin:'https://'+journalHost}});
  request({method:'POST'}).headers.delete('origin');
  assert.equal(await journalStaff(req),null);
  assert.equal(await journalStaff(request({method:'PUT'})),null);
  member.active=false;await check(401,action);member.active=true;
  session='unknown@example.test';await check(401);
  session=null;cookie='mobile-token';await check(401);
  session=email;env.ADMIN_EMAILS='other@example.test';await check(401);

  // The reservations subdomain keeps its own role gate and app session.
  assert.equal((await journalStaff(request({domain:journalHost})))?.email,email);
  assert.equal(journalHostAllowed(),true);
  assert.equal(await journalStaff(request({domain:journalHost,headers:{authorization:'Bearer expired'}})),null);
  cookie=undefined;
  assert.equal((await journalStaff(request({domain:journalHost,headers:{authorization:'Bearer mobile-token'}})))?.role,'superadmin');
  env.ADMIN_EMAILS=email;
  assert.deepEqual([scans,limits,slots,advice],[[],[],[],[]]);

  member.role='admin';
  const viewer=await getCalendarUser(request({suffix:'/calendar'}));
  assert.equal(viewer.role,'viewer');assert.equal(viewer.restricted,true);
  const summary=await check(200);
  assert.equal(summary.orders,undefined);
  assert.deepEqual(scans,[[day,false,true]]);
  assert.deepEqual(summary.hotels[0].rooms,[
    {number:21,state:'booking'},{number:22,state:'closed'},
    {number:23,state:'free'},{number:901,state:'hold'},
  ]);
  assert.equal(summary.hotels[0].free,1);
  assert.equal(summary.findings[0].room,21);
  const native=await checkShift(day,false);
  assert.equal(native.hotels[0].rooms,undefined);
  assert.equal(native.findings[0].room,undefined);
  await check(403,action);
  member.role='superadmin';
  assert.equal((await getCalendarUser(request({suffix:'/calendar'}))).role,'editor');
  const report=await check(200,undefined,{domain:'www.'+host});
  assert.equal(report.orders,4);assert.equal(report.advice,undefined);
  assert.deepEqual(scans.at(-1),[day,true,true]);
  assert.deepEqual(limits.at(-1),['overview:'+actor,45]);
  for(const input of [{},null,[],{action:'other'},{...action,role:'admin'},{...action,note:'x'.repeat(513)}])
    await check(400,input);
  await check(400,action,{headers:{'content-type':'text/plain'}});
  allowed=false;await check(429);await check(429,action);allowed=true;
  assert.deepEqual([slots,advice],[[],[]]);
  assert.equal(scans.length,2);
  quota={data:false};await check(429,action);
  quota={error:'PRIVATE'};await check(503,action);
  assert.equal(advice.length,0);assert.equal(scans.length,2);
  quota={data:true};
  assert.equal((await check(200,action)).advice,'Звірте час подій.');
  assert.deepEqual(slots.at(-1),['ops_take_ai_slot',{p_actor:actor}]);
  assert.equal(advice.length,1);
  failure='model';assert.equal((await check(200,action)).orders,4);
  failure='scan';await check(503);
  failure='midnight';await check(503);
  console.log('Web desk host, access, calendar roles, overview and advice checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1});
