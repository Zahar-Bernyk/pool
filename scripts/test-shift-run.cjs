const assert = require('node:assert/strict');
const {createHash,randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {resolve,dirname} = require('node:path');
const ts = require('typescript');
const {createClient} = require('@supabase/supabase-js');

// The real worker and PostgREST builder run against in-memory tables. No APNs, secrets or network.
const env = {VERCEL_ENV:'production'};
const hash = s=>createHash('sha256').update(s).digest('hex');
const day = '2026-12-13', minute = 60000;
let timestamp = Date.parse(day+'T06:00:00Z'); // 08:00 in Kyiv
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [timestamp])); }
  static now() { return timestamp; }
}
const device = letter=>({
  token:letter.repeat(64),staff_email:letter+'@example.test',shift_alerts:true,shift_digest:true,
  updated_at:new Clock().toISOString(),
});
const phone=device('a'), other=device('b'), inactive=device('c');
const identity=d=>hash(d.token+':'+d.staff_email);
const devices=[phone,other,inactive];
const runs=[], receipts=[], pushes=[], checks=[], logs=[];
const tables={ops_push_devices:devices,pm_shift_runs:runs,pm_shift_receipts:receipts};
let req, fail, fixtureError, rejected, allowed=true, configured=true, active=[phone], issues=[];
function enqueue(kind='scan',probe_hash=null,age=0) {
  const secret=randomUUID()+randomUUID();
  const row={id:randomUUID(),kind,probe_hash,status:'queued',ticket:hash(secret),created_at:new Clock(timestamp-age).toISOString()};
  runs.push(row);
  return {row,authorization:'Shift '+secret};
}
const privateData=/PRIVATE|@example|[a-c]{64}|Shift [0-9a-f-]+/i;
async function fixture(url,opts) {
  const {pathname,searchParams:q}=new URL(url);
  const table=pathname.split('/').at(-1), rows=tables[table];
  const body=opts.body && JSON.parse(opts.body);
  assert.ok(rows,'Unexpected table '+table);
  if (fail===table || fail===table+':'+opts.method) return Response.json({message:'PRIVATE'},{status:400});
  let result=rows;
  for (const [key,value] of q) {
    if (['select','limit','order','on_conflict','columns'].includes(key)) continue;
    const arg=value.slice(value.indexOf('.')+1);
    if (value.startsWith('eq.')) result=result.filter(r=>String(r[key])===arg);
    else if (value.startsWith('gt.')) result=result.filter(r=>r[key]>arg);
    else if (value.startsWith('gte.')) result=result.filter(r=>r[key]>=arg);
    else if (value.startsWith('in.')) result=result.filter(r=>arg.slice(1,-1).split(',').includes(r[key]));
    else assert.fail('Unexpected filter '+key);
  }
  if (opts.method==='PATCH') {
    assert.equal(table,'pm_shift_runs');
    if (body.status==='running') {
      assert.match(q.get('ticket')||'',/^eq\.[a-f0-9]{64}$/);
      assert.equal(q.get('status'),'eq.queued');
      assert.match(q.get('created_at')||'',/^gt\./);
    }
    for (const row of result) Object.assign(row,body);
  } else if (opts.method==='POST') {
    assert.equal(table,'pm_shift_receipts');
    result=[body].flat();
    for (const row of result) {
      assert.doesNotMatch(JSON.stringify(row),privateData);
      const prior=rows.find(r=>r.device===row.device && r.day===row.day);
      if (prior) Object.assign(prior,row); else rows.push(row);
    }
  } else assert.equal(opts.method,'GET');
  if (!q.has('select')) return new Response(null,{status:204});
  const columns=q.get('select').split(',');
  return Response.json(result.map(row=>Object.fromEntries(columns.map(c=>[c,row[c]]))),{
    headers:{'content-range':(result.length?'0-'+(result.length-1):'*')+'/'+result.length},
  });
}
const db=createClient('https://fixture.invalid','fixture',{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async(...args)=>{
    try { return await fixture(...args); }
    catch(e) { fixtureError=e; return Response.json({message:'PRIVATE'},{status:400}); }
  }},
});
const mocks={
  'server-only':{},'next/server':{NextResponse:Response},'next/headers':{headers:()=>req.headers},
  '@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/supabase/server':{},
  '@/lib/rate-limit':{clientIp:()=> 'fixture',allow:()=>allowed},
  '@/lib/apns':{
    staffPushConfigured:()=>configured,
    staffTokens:async()=>active.map(d=>d.token),
    pushToTokens:async(tokens,title,body,options)=>{
      pushes.push({tokens,title,body,options});
      const failed=tokens.filter(t=>t===rejected).length;
      return {accepted:tokens.length-failed,failed,configuration:0,limited:0,invalid:[]};
    },
  },
  '@/lib/ops/shift-check':{checkShift:async(date,orders)=>{
    checks.push([date,orders]);
    if (fail==='check') throw Error('PRIVATE');
    return {day:date,through:date,events:2,hotels:[{hotel:'manor',free:3,total:15,arrivals:2,departures:4}],
      findings:issues.map(key=>({id:hash(key),title:'PRIVATE',detail:'PRIVATE',priority:'urgent',day:date,destination:'events'}))};
  }},
};
const cache=new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  function localRequire(name) {
    if (Object.hasOwn(mocks,name)) return mocks[name];
    if (name.startsWith('@/')) return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if (name.startsWith('.')) return load(resolve(dirname(file),name+'.ts'));
    if (name.startsWith('node:')) return require(name);
    throw Error('Unmocked module '+name);
  }
  const js=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
  }).outputText;
  const exports={}, log=(...args)=>logs.push(args);
  new Function('exports','require','process','Date','fetch','console',js)(
    exports,localRequire,{env},Clock,()=>{throw Error('No network');},{warn:log,error:log,log}
  );
  cache.set(file,exports);
  return exports;
}
const {POST}=load(resolve(__dirname,'../app/api/reservations/shift/run/route.ts'));
const {journalHost:host}=load(resolve(__dirname,'../lib/reservations/types.ts'));
async function execute(job,headers={}) {
  req=new Request('https://'+host+'/api/reservations/shift/run',{
    method:'POST',headers:{host,'content-type':'application/json',authorization:job.authorization,...headers},body:'{}',
  });
  const response=await POST(req);
  if (fixtureError) throw fixtureError;
  const text=await response.text();
  assert.equal(text,'');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.doesNotMatch(JSON.stringify(job.row),privateData);
  assert.doesNotMatch(JSON.stringify(logs),privateData);
  for (const {title,body,options} of pushes) {
    assert.doesNotMatch(JSON.stringify({title,body,options}),privateData);
    assert.ok(title && body);
  }
  return response.status;
}
function sent(...tokens) {
  assert.deepEqual(pushes.flatMap(p=>p.tokens).sort(),tokens.sort());
  return pushes.splice(0);
}
async function scan(expected='ok') {
  const job=enqueue();
  const status=await execute(job);
  assert.equal(job.row.status,expected);
  assert.ok(job.row.finished_at);
  assert.equal(status,expected==='ok'?204:503);
  timestamp+=15*minute;
  return job.row;
}
(async()=>{
  const probe=enqueue('probe',identity(phone));
  assert.equal(await execute(probe,{host:'wrong.test'}),404);
  env.VERCEL_ENV='preview';
  assert.equal(await execute(probe),404);
  env.VERCEL_ENV='production';
  for (const authorization of ['', 'Bearer token', 'Shift '+randomUUID(), 'Shift '+randomUUID()+randomUUID()])
    assert.equal(await execute(probe,{authorization}),401);
  assert.equal(await execute(enqueue('scan',null,60*minute)),401);
  assert.equal(probe.row.status,'queued');
  assert.deepEqual(checks,[]);
  sent();

  allowed=false; assert.equal(await execute(probe),429); allowed=true;
  fail='pm_shift_runs'; assert.equal(await execute(probe),503); fail=undefined;
  assert.equal(probe.row.status,'queued');
  assert.equal(await execute(probe),204);
  assert.equal(probe.row.status,'ok');
  assert.equal(probe.row.accepted,1);
  assert.deepEqual(sent(phone.token)[0].options,{destination:'test',testId:probe.row.id,collapseId:probe.row.id});
  assert.equal(await execute(probe),401);
  for (const invalid of [identity(other),identity(inactive),identity({...phone,staff_email:'new@example.test'})]) {
    const mismatch=enqueue('probe',invalid);
    assert.equal(await execute(mismatch),503);
    assert.equal(mismatch.row.status,'failed');
  }
  rejected=phone.token;
  const refused=enqueue('probe',identity(phone));
  assert.equal(await execute(refused),503);
  assert.equal(refused.row.problem,'unacknowledged');
  rejected=undefined;
  sent(phone.token);
  active=[phone,other];
  assert.equal(await execute(enqueue('probe',identity(phone))),503);
  assert.deepEqual(checks,[]);
  assert.deepEqual(receipts,[]);
  sent();

  // 08:00 Kyiv. An opted-out phone receives no digest, even though it is active.
  other.shift_digest=false;
  const morning=await scan();
  assert.equal(morning.accepted,1);
  assert.equal(sent(phone.token)[0].options.destination,'shift');
  assert.equal(receipts.length,1);
  assert.deepEqual(checks,[[day,false]]);
  assert.equal(receipts[0].device,identity(phone));
  assert.equal(receipts[0].day,day);
  assert.equal(receipts[0].digest,true);
  await scan();
  sent();

  // 08:30. Only subscribers to alerts receive the newly detected issue.
  other.shift_alerts=false;
  issues=['first'];
  await scan();
  sent(phone.token);
  assert.deepEqual(receipts[0].delivered,[hash('first')]);
  await scan();
  sent();

  // 09:00. The second device's rejection must not suppress the individual retry.
  other.shift_alerts=true;
  issues.push('second');
  rejected=other.token;
  const partial=await scan('failed');
  assert.equal(partial.accepted,1);
  assert.equal(partial.failures,1);
  sent(phone.token,other.token);
  assert.equal(receipts.length,1);
  assert.deepEqual(receipts[0].delivered.sort(),issues.map(hash).sort());
  rejected=undefined;
  await scan();
  sent(other.token);
  assert.equal(receipts.length,2);
  await scan();
  sent();

  issues.push('third');
  const before=JSON.stringify(receipts);
  configured=false; await scan('failed'); configured=true;
  for (fail of ['check','ops_push_devices','pm_shift_receipts:GET']) await scan('failed');
  fail=undefined;
  assert.equal(JSON.stringify(receipts),before);
  sent();
  fail='pm_shift_receipts:POST';
  await scan('failed');
  const sentBefore=sent(phone.token,other.token);
  assert.equal(JSON.stringify(receipts),before);
  fail=undefined;
  timestamp=Date.parse(day+'T18:45:00Z'); // 20:45 in Kyiv
  await scan();
  const retried=sent(phone.token,other.token);
  assert.equal(retried[0].options.collapseId,sentBefore[0].options.collapseId);
  issues.push('late');
  await scan();
  sent();
  timestamp=Date.parse('2026-12-14T05:45:00Z');
  await scan();
  sent();
  timestamp=Date.parse('2026-12-14T07:00:00Z'); // 09:00, outside the digest hour
  issues=[];
  await scan();
  sent();
  console.log('Shift worker fixtures passed: authorization, one-use tickets, targeted probe, opt-outs, Kyiv hours, daily digest, deduplication, per-device retry, failures and privacy.');
})().catch(e=>{console.error(e);process.exitCode=1;});
