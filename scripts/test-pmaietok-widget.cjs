const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve, dirname} = require('node:path');
const ts = require('typescript');

// Use the real request parsing, staff authorization, encryption and aggregation.
// In-memory fixtures replace the network, database and clock.
const env = {VERCEL_ENV: 'production', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-secret-key-for-the-widget-'.repeat(2)};
const email = 'employee@example.test';
let req, failTable, truncate;
let timestamp = Date.parse('2026-12-12T22:10:00.000Z'); // 13 Dec in Kyiv
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [timestamp])); }
  static now() { return timestamp; }
}
const day = '2026-12-13', prev = '2026-12-12', next = '2026-12-14';
const stay = (room,check_in,check_out,extra={}) => ({
  hotel: 'manor', room, check_in, check_out, guests:['DoNotReturn'], note:'DoNotReturn',
  kind:'booking', status:'active', ...extra,
});
const staff = {email,role:'admin',active:true};
const tables = {
  staff_roles:[staff],
  ops_rooms:[
    ...[21,22,23,24,901,902,903].map(number=>({number,hotel:'manor'})),
    {number:1,hotel:'opal'}, {number:2,hotel:'opal'},
  ],
  ops_entries:[
    stay(21,day,next),stay(21,day,next),stay(22,prev,day),
    stay(23,prev,day),stay(23,day,next),stay(24,day,next,{kind:'closed'}),
    stay(902,day,next,{status:'cancelled'}),stay(903,prev,day,{kind:'closed'}),
    stay(1,prev,next,{hotel:'opal'}),
  ],
  room_bookings:[
    stay(901,day,next),stay(902,prev,day),stay(903,day,next,{status:'inactive'}),
  ],
};
const queried=[];
const db = {
  auth:{ getUser:async token=>({data:{user:token==='mobile-staff'?{email}:null}}) },
  from(table) {
    assert.ok(Object.hasOwn(tables,table));
    queried.push(table);
    let rows = tables[table], columns, count;
    function result(single) {
      if (failTable===table) return {error: {message: 'DoNotReturn'}};
      const data = rows.map(row=>Object.fromEntries(columns.map(c=>[c,row[c]])));
      return {data:single ? data[0] ?? null : data, count:count ? rows.length + (table===truncate?1:0):null};
    }
    return {
      select(fields,params) {
        columns=fields.split(',').map(s=>s.trim());
        assert.doesNotMatch(fields,/\*|guests|phone|note|amount/);
        count=params?.count==='exact';
        return this;
      },
      eq(key,value) { rows=rows.filter(row=>row[key]===value); return this; },
      lte(key,value) { rows=rows.filter(row=>row[key]<=value); return this; },
      gte(key,value) { rows=rows.filter(row=>row[key]>=value); return this; },
      maybeSingle() { return Promise.resolve(result(true)); },
      then(done,reject) { return Promise.resolve(result(false)).then(done,reject); },
    };
  },
};
const mocks = {
  'server-only':{},
  'next/headers':{headers:()=>req.headers},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>{ throw Error('Cookie authentication attempted'); }},
};
const cache = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const localRequire = name=>{
    if (Object.hasOwn(mocks,name)) return mocks[name];
    if (name.startsWith('@/')) return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if (name.startsWith('.')) return load(resolve(dirname(filename),name+'.ts'));
    return require(name);
  };
  const js = ts.transpileModule(readFileSync(filename,'utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const exports = {};
  new Function('exports','require','process','Date','fetch',js)(exports,localRequire,{env},Clock,()=>{throw Error('No network');});
  cache.set(filename,exports);
  return exports;
}
const route=load(resolve(__dirname,'../app/api/reservations/widget/route.ts'));
const {journalHost:host}=load(resolve(__dirname,'../lib/reservations/types.ts'));
const origin='https://'+host, url=origin+'/api/reservations/widget';
async function call(method,status,headers,query,body) {
  queried.length=0;
  req=new Request(url+query,{method,headers:{host,...headers},body});
  const response=await route[method](req);
  assert.equal(response.status,status,[method,query].join(' '));
  assert.match(response.headers.get('cache-control'),/no-store/);
  const value=await response.json();
  assert.doesNotMatch(JSON.stringify(value),/DoNotReturn|employee@example|mobile-staff|synthetic-secret/);
  if(status!==200) assert.deepEqual(Object.keys(value),['error']);
  return value;
}
const post=(status,headers={},body='{}',query='')=>call('POST',status,{
  authorization:'Bearer mobile-staff',origin,'content-type':'application/json',...headers,
},query,body);
const get=(status,authorization,query='?hotel=manor',headers={})=>call('GET',status,{authorization,...headers},query);
(async()=>{
  await post(404,{host:'wrong.test'});
  await post(403,{origin:'http://'+host});
  await post(401,{authorization:'',cookie:'staff=valid'});
  await post(401,{authorization:'Bearer invalid'});
  await post(400,{'content-type':'application/jsonp'});
  await post(400,{'sec-fetch-site':'cross-site'});
  await post(400,{},'[]');
  await post(400,{},'{"role":"superadmin"}');
  await post(400,{},'{}','?guest=any');
  staff.active=false; await post(401); staff.active=true;
  const ticket=await post(200);
  assert.deepEqual(Object.keys(ticket).sort(),['expiresAt','grant']);
  const {grant,expiresAt}=ticket;
  assert.equal(expiresAt,Clock.now()/1000+604800);
  assert.match(grant,/^[A-Za-z0-9_-]+$/);
  assert.ok(!Buffer.from(grant,'base64url').includes(email));
  staff.role='superadmin'; assert.notEqual((await post(200)).grant,grant);
  const token='PMWidget '+grant;
  await get(404,token,'?hotel=manor',{host:'wrong.test'});
  await get(401,'Bearer mobile-staff');
  await get(401,'','?hotel=manor',{cookie:'staff=valid'});
  await get(401,token+'=');
  await get(401,'PMWidget '+(grant[0]==='a'?'b':'a')+grant.slice(1));
  assert.deepEqual(queried,[]);
  await post(401,{authorization:token});
  for (const query of ['', '?hotel=other','?hotel=opal&hotel=manor','?hotel=opal&day='+prev]) await get(400,token,query);
  assert.deepEqual(await get(200,token),{
    hotel:'manor',day,free:3,total:7,arrivals:4,departures:3,updatedAt:Clock.now()/1000,
  });
  staff.role='admin';
  assert.deepEqual(await get(200,token,'?hotel=opal'),{
    hotel:'opal',day,free:1,total:2,arrivals:0,departures:0,updatedAt:Clock.now()/1000,
  });
  assert.ok(!queried.includes('room_bookings'));
  staff.active=false; await get(401,token);assert.deepEqual(queried,['staff_roles']);staff.active=true;
  staff.role='other';await get(401,token);staff.role='admin';
  for(const key of Object.keys(tables)) {failTable=key;await get(503,token);}
  failTable=undefined;
  truncate='ops_entries';await get(503,token);truncate=undefined;
  const rooms=tables.ops_rooms;
  tables.ops_rooms=[];await get(503,token);tables.ops_rooms=rooms;
  env.VERCEL_ENV='preview';await get(401,token);env.VERCEL_ENV='production';
  timestamp=expiresAt*1000;await get(401,token);
  assert.deepEqual(queried,[]);
  env.SUPABASE_SERVICE_ROLE_KEY='';await post(503);await get(503,token);
  console.log('Widget fixtures passed: bearer / role / revocation, grant tampering and expiry, Kyiv day, two hotels, shared rooms, closures, online stays, partial reads and privacy.');
})().catch(e=>{console.error(e);process.exitCode=1;});
