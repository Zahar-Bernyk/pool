// node scripts/test-pmaietok-push.cjs
// No network access. Exercise the real route, auth checks, quota, signing,
// HTTP/2 outcomes, fan-out and calendar delivery receipts with in-memory I/O.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const {resolve,dirname} = require('node:path');
const {readFileSync} = require('node:fs');
const ts = require('typescript');
const pair = crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const pem = pair.privateKey.export({type:'pkcs8',format:'pem'});
const topic = 'com.folditgroup.pmaietok';
const env = {
  VERCEL_ENV:'production', SUPABASE_SERVICE_ROLE_KEY:'fixture',
  APNS_TEAM_ID:'TESTTEAM01', APNS_KEY_ID:'TESTKEY001', APNS_BUNDLE_ID:topic,
  APNS_PRIVATE_KEY:pem.replaceAll('\n','\\n'),
};
const token = 'a'.repeat(64), other = 'b'.repeat(64), legacy = 'c'.repeat(64);
const manager = 'manager@example.test', staff = 'staff@example.test';
let req, quota = true, calls = [], replies = [], logs = [], attempts = [];
const now = new Date().toISOString();
const tables = {
  staff_roles:[{email:manager,role:'superadmin',active:true},{email:staff,role:'admin',active:true}],
  ops_push_devices:[{token:other,staff_email:staff,updated_at:now}],
  device_tokens:[{token:legacy,updated_at:now}],
  ops_rooms:[{number:21,hotel:'manor'}],ops_push_events:[],ops_changes:[],
};
const db = {
  auth:{getUser:async value=>({data:{user:value==='mobile' ? {email:manager} : null}})},
  async rpc(name,{p_actor}){attempts.push({name,p_actor});return {data:quota}},
  from(table) {
    let remove = false, limit = Infinity, predicates = [];
    function read() {
      const list = table==='ops_push_recipients' ?
        tables.ops_push_devices.filter(d=>tables.staff_roles.some(s=>s.active && d.staff_email===s.email)
          && +new Date(d.updated_at)>=Date.now()-90*86400000) : tables[table];
      const data = list.filter(r=>predicates.every(p=>p(r))).slice(0,limit);
      if(remove) tables[table]=list.filter(r=>!data.includes(r));
      return {data};
    }
    return {
      select(){return this}, order(){return this},
      limit(n){limit=n;return this},
      delete(){remove=true;return this},
      eq(k,v){predicates.push(r=>r[k]===v);return this},
      gt(k,v){predicates.push(r=>r[k]>v);return this},
      gte(k,v){predicates.push(r=>r[k]>=v);return this},
      lte(k,v){predicates.push(r=>r[k]<=v);return this},
      in(k,values){predicates.push(r=>values.includes(r[k]));return this},
      async maybeSingle(){return {data:read().data[0]}},
      async upsert(row,{onConflict:key}){
        tables[table] = [...tables[table].filter(r=>r[key]!==row[key]),row];
        return {};
      },
      then(resolve,reject){return Promise.resolve(read()).then(resolve,reject)},
    };
  },
};
const http2 = {
  connect(host) {
    const session = new EventEmitter();
    session.destroy = ()=>session.emit('close');
    session.request = headers=>{
      const stream = new EventEmitter();
      stream.end = payload=>{
        calls.push({host,headers,payload:JSON.parse(payload)});
        const [status,reason,timestamp] = replies.shift() || [200];
        queueMicrotask(()=>{
          if(status==='hang') return;
          if(status==='disconnect') return session.emit('error',Error('private-detail'));
          if(status==='reset') return stream.emit('error',Error('private-detail'));
          stream.emit('response',{':status':status});
          if(reason) stream.emit('data',JSON.stringify({reason,timestamp}));
          stream.emit('end');
          stream.emit('close');
        });
      };
      return stream;
    };
    return session;
  },
};
const mocks = {
  'server-only':{}, 'node:http2':http2, 'node:crypto':crypto, 'node:net':require('node:net'),
  'next/headers':{headers:()=>req.headers}, 'next/server':{NextResponse:Response},
  '@/lib/supabase/admin':{createAdminClient:()=>db}, '@/lib/supabase/server':{},
};
const cache = new Map();
function load(file) {
  if(cache.has(file)) return cache.get(file);
  function localRequire(name) {
    if(Object.hasOwn(mocks,name))return mocks[name];
    if(name.startsWith('@/'))return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if(name.startsWith('.'))return load(resolve(dirname(file),name+'.ts'));
    throw Error('Unmocked dependency: '+name);
  }
  const js = ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{
    esModuleInterop:true, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }}).outputText;
  const exports = {};
  new Function('exports','require','process','fetch','setTimeout','console',js)(
    exports,localRequire,{env},undefined,fn=>setTimeout(fn,5),{warn:(...args)=>logs.push(args)}
  );
  cache.set(file,exports);
  return exports;
}
const route = load(resolve(__dirname,'../app/api/reservations/devices/route.ts'));
const {journalHost:host} = load(resolve(__dirname,'../lib/reservations/types.ts'));
const push = load(resolve(__dirname,'../lib/apns.ts'));
const {notifyCalendarChange,notifyCalendarBatch,notifyStaffActivity} = load(resolve(__dirname,'../lib/ops/notifications.ts'));
async function check(status, body, method='POST', extra={}) {
  req = new Request('https://'+host+'/api/reservations/devices',{
    method,body:JSON.stringify(body),headers:{host,origin:'https://'+host,'content-type':'application/json',authorization:'Bearer mobile',...extra},
  });
  const response = await route[method](req);
  const result = await response.json();
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.doesNotMatch(JSON.stringify(result),/private-detail|@example|TESTKEY|[a-f0-9]{32}/);
  if(status!==200) assert.deepEqual(Object.keys(result),['error']);
  return result;
}
async function main(){
  const test = {token,test:true};
  await check(401,test,'POST',{authorization:''});
  await check(403,test,'POST',{origin:'https://wrong.example'});
  await check(404,test,'POST',{host:'wrong.example'});
  await check(400,{token,test:'true'});
  await check(400,{token:'not-a-token'});
  await check(400,{token,body:'override'});
  await check(403,test);
  await check(403,{token:other,test:true});
  await check(200,{token:other},'DELETE');
  assert.equal(tables.ops_push_devices.length,1);
  tables.staff_roles[0].active=false;
  await check(401,{token});
  tables.staff_roles[0].active=true;
  env.APNS_PRIVATE_KEY='broken';
  assert.deepEqual(await check(200,{token}),{ok:true,configured:false});
  await check(503,test);
  env.APNS_PRIVATE_KEY=pem.replaceAll('\n','\\n');
  assert.deepEqual(await check(200,{token:token.toUpperCase()}),{ok:true,configured:true});
  env.VERCEL_ENV='preview';
  await check(503,test);
  await notifyStaffActivity('Подія','events','preview');
  await push.notifyDevices('Оплата','private-detail');
  env.VERCEL_ENV='production';
  env.VERCEL_TARGET_ENV='staging';
  assert.equal(push.staffPushConfigured(),false);
  delete env.VERCEL_TARGET_ENV;
  env.APNS_ENV='sandbox';
  assert.equal(push.staffPushConfigured(),false);
  env.APNS_ENV='production';
  assert.equal(calls.length,0);
  assert.deepEqual(await check(200,test),{ok:true});
  assert.equal(calls.length,1);
  const {headers,host:origin}=calls[0];
  assert.equal(origin,'https://api.push.apple.com');
  assert.equal(headers[':path'],'/3/device/'+token);
  assert.equal(headers['apns-topic'],topic);
  assert.equal(headers['apns-push-type'],'alert');
  const [header,claims,signature]=headers.authorization.slice(7).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'ES256',kid:env.APNS_KEY_ID});
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).iss,env.APNS_TEAM_ID);
  assert.ok(crypto.verify('sha256',Buffer.from(header+'.'+claims),{key:pair.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
  replies=[[503,'ServiceUnavailable']];
  await check(502,test);
  quota=false;
  await check(429,test);
  quota=true;
  await check(429,test);
  assert.equal(calls.length,2);
  assert.equal(attempts.length,3);
  assert.equal(attempts[0].name,'ops_take_ai_slot');
  assert.match(attempts[0].p_actor,/^[\da-f-]{36}$/);
  env.APNS_PRIVATE_KEY=Buffer.from(pem).toString('base64');
  assert.equal(push.staffPushConfigured(),true);
  const send=()=>push.pushToTokens([token,token], 'Тест','Перевірка');
  for(const failure of ['disconnect','reset','hang',500]) {
    replies=[[failure]];
    assert.equal((await send()).failed,1);
  }
  replies=[[429,'TooManyRequests'],[200]];
  assert.equal((await send()).accepted,1);
  replies=[[403,'ExpiredProviderToken'],[200]];
  assert.equal((await send()).accepted,1);
  replies=[[429,'TooManyRequests'],[429,'TooManyRequests']];
  assert.equal((await send()).limited,1);
  replies=[[400,'DeviceTokenNotForTopic']];
  assert.equal((await send()).configuration,1);
  replies=[[410,'Unregistered',Date.now()-86400000]];
  await push.removeExpired(db,await send());
  assert.equal(tables.ops_push_devices.length,2,'keep fresh registration');
  calls=[];
  await notifyStaffActivity('Запис оновлено','journal','order-1');
  await notifyStaffActivity('Запис оновлено','journal','order-1');
  assert.equal(calls.length,1);
  assert.equal(calls[0].headers[':path'],'/3/device/'+token);
  assert.equal(calls[0].payload.destination,'journal');
  await notifyStaffActivity('Подія','events','event-1');
  assert.equal(calls.length,3);
  tables.staff_roles[1].active=false;
  await notifyStaffActivity('Подія','events','event-2');
  assert.equal(calls.length,4);
  const change={action:'book',room:21,check_in:'2026-12-21',guests:['private-detail'],note:'private-detail'};
  const id=crypto.randomUUID();
  replies=[[503]];
  await notifyCalendarChange(id,'manor',change);
  assert.equal(tables.ops_push_events.length,0);
  await notifyCalendarChange(id,'manor',change);
  await notifyCalendarChange(id,'manor',change);
  assert.equal(calls.length,6);
  assert.equal(tables.ops_push_events[0].change_id,id);
  assert.equal(calls[4].headers['apns-collapse-id'],calls[5].headers['apns-collapse-id']);
  assert.equal(calls[5].payload.destination,'ops_calendar');
  assert.match(calls[5].payload.aps.alert.body,/№21/);
  assert.equal(calls[5].payload.day,change.check_in);
  await notifyCalendarBatch(crypto.randomUUID(),'opal',[change,{...change,check_in:'2026-12-22'}]);
  assert.equal(calls[6].payload.hotel,'opal');
  assert.equal(calls[6].payload.day,undefined);
  await push.notifyDevices('Бронювання','private-detail',{destination:'pool',note:'private-detail'});
  assert.equal(calls[7].headers[':path'],'/3/device/'+token);
  assert.equal(calls[7].payload.destination,'pool');
  env.APNS_BUNDLE_ID='other.test.app';
  await push.notifyDevices('Бронювання','private-detail');
  assert.equal(calls[8].headers[':path'],'/3/device/'+legacy);
  assert.doesNotMatch(JSON.stringify([calls.map(c=>c.payload),logs]),/private-detail|@example|TESTKEY|[a-f0-9]{32}/);
  env.APNS_BUNDLE_ID=topic;
  replies=[[410,'Unregistered',Date.now()]];
  await push.removeExpired(db,await send());
  assert.equal(tables.ops_push_devices.length,1);
  await check(200,{token});
  await check(200,{token},'DELETE');
  await check(403,test);
  console.log('PMaietok push: auth, single-device tests, APNs signing, errors, recipients, privacy and replay checks passed.');
}
main().catch(error=>{ console.error(error);process.exitCode=1; });
