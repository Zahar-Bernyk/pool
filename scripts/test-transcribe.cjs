// Offline only. Use the real auth and request handler with synthetic M4A boxes.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve,dirname} = require('node:path');
const ts = require('typescript');
const env = {VERCEL_ENV:'production',SUPABASE_SERVICE_ROLE_KEY:'fixture-actor',OPENAI_API_KEY:'fixture-provider'};
const staff = {email:'staff@example.test',role:'admin',active:true};
const dbCalls = [], limits = [], uploads = [];
let req, allowed = true, slot = {data:true}, responses = [], cookieReads = 0;
const db = {
  auth:{getUser:async t=>({data:{user:t==='staff-token' ? {email:staff.email} : null}})},
  from(name) {
    dbCalls.push(name);
    return {select:()=>({eq:()=>({maybeSingle:async()=>({data:staff})})})};
  },
  async rpc(name,args) { dbCalls.push([name,args]); return slot; },
};
async function provider(url, options) {
  const {body,headers,signal,cache,method,redirect} = options;
  const file = body.get('file');
  uploads.push({url,method,redirect,cache,headers,signal,form:[...body.entries()].filter(([k])=>k!=='file'),
    name:file.name,type:file.type,bytes:Buffer.from(await file.arrayBuffer())});
  const next = responses.shift();
  if (next instanceof Error) throw next;
  return next;
}
const mocks = {
  'server-only':{},'next/server':{NextResponse:Response},'next/headers':{headers:()=>req.headers},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>{cookieReads++;throw Error('Do not read cookies');}},
  '@/lib/rate-limit':{allow:(...args)=>{limits.push(args);return allowed;}},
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
  new Function('exports','require','process','fetch',js)(exports,localRequire,{env},provider);
  cache.set(file,exports);
  return exports;
}
const {POST} = load(resolve(__dirname,'../app/api/reservations/transcribe/route.ts'));
const {journalHost:host} = load(resolve(__dirname,'../lib/reservations/types.ts'));
const {journalActor} = load(resolve(__dirname,'../lib/reservations/auth.ts'));
const actor = journalActor(staff.email);
function box(name,value,extended=false) {
  const data = Buffer.from(value);
  const header = Buffer.alloc(extended?16:8);
  header.writeUInt32BE(extended?1:data.length+8);
  header.write(name,4);
  if (extended) header.writeBigUInt64BE(BigInt(data.length+16),8);
  return Buffer.concat([header,data]);
}
const ftyp = box('ftyp','M4A \0\0\0\0isom');
const moov = box('moov','soun mp4a');
const mdat = box('mdat','audio-fixture',true);
const clip = Buffer.concat([ftyp,mdat,moov]);
const headers = {host,origin:'https://'+host,authorization:'Bearer staff-token','content-type':'audio/mp4'};
const privateError = () => Response.json({error:{message:'private upstream fixture'}},{status:500});
async function check(status,body=clip,changes={},signal) {
  req = new Request('https://'+host+'/api/reservations/transcribe',{
    method:'POST',headers:{...headers,...changes},body,signal,duplex:'half',
  });
  const response = await POST(req);
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  const data = await response.json();
  if (status!==200) {
    assert.deepEqual(Object.keys(data),['error']);
    assert.match(data.error,/[а-яіїє]/i);
    assert.doesNotMatch(data.error,/fixture|private|staff|example|token|audio-fixture/i);
  }
  return data;
}
(async()=>{
  await check(404,clip,{host:'alternate.example.test'});
  await check(403,clip,{origin:'https://other.example.test'});
  await check(403,clip,{'sec-fetch-site':'cross-site'});
  for (const authorization of ['','Basic abc','Bearer x,y','Bearer wrong']) await check(401,clip,{authorization});
  staff.active=false;await check(401);staff.active=true;
  staff.role='guest';await check(401);staff.role='admin';
  assert.equal(cookieReads,0);
  assert.equal(limits.length,0);
  await check(415,clip,{'content-type':'application/json'});
  await check(415,clip,{'content-encoding':'gzip'});
  env.OPENAI_API_KEY='';await check(503);env.OPENAI_API_KEY='fixture-provider';
  allowed=false;await check(429);allowed=true;
  assert.deepEqual(limits,[['transcribe:'+actor,8]]);
  await check(400,clip,{'content-length':'abc'});
  await check(400,clip,{'content-length':String(clip.length+1)});
  await check(413,clip,{'content-length':'3400001'});
  await check(413,clip,{'content-length':'8'});
  let cancelled=false;
  await check(413,new ReadableStream({
    start(c){c.enqueue(Buffer.alloc(3_400_000));c.enqueue(Buffer.from([0]));},
    cancel(){cancelled=true;},
  }));
  assert.ok(cancelled);
  await check(400,clip,{},AbortSignal.abort());
  await check(400,new ReadableStream({start(c){c.error(Error('private failure'));}}));
  for (const bad of [null,Buffer.alloc(0),Buffer.from('audio-fixture'),clip.subarray(0,-1),ftyp,
      Buffer.concat([ftyp,moov]),Buffer.concat([ftyp,mdat]),Buffer.concat([ftyp,moov,box('mdat','')]),
      Buffer.concat([ftyp,mdat,box('moov','vide soun mp4a')]),Buffer.concat([ftyp,mdat,box('moov','soun')]),
      Buffer.concat([box('ftyp','badbrand'),moov,mdat]),Buffer.concat([ftyp,mdat.subarray(0,12)]),
      Buffer.concat([ftyp,mdat,moov,Buffer.from([0,0,0,3,1,2,3,4])])]) await check(400,bad);
  assert.ok(dbCalls.every(x=>x==='staff_roles'));
  slot={error:{message:'private fixture'}};await check(503);
  slot={data:'true'};await check(503);
  slot={data:false};await check(429);
  slot={data:true};
  assert.equal(uploads.length,0);
  const words='Перевір заїзди на завтра.';
  responses=[Response.json({text:'  '+words+'  ',languages:[{code:'uk'}],metadata:'private'})];
  const streamed=new ReadableStream({start(c){c.enqueue(clip.subarray(0,3));c.enqueue(clip.subarray(3));c.close();}});
  assert.deepEqual(await check(200,streamed),{text:words});
  const first=uploads[0];
  assert.equal(first.url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(first.method,'POST');assert.equal(first.redirect,'error');assert.equal(first.cache,'no-store');
  assert.ok(first.signal instanceof AbortSignal);
  assert.deepEqual(first.headers,{Authorization:'Bearer fixture-provider'});
  assert.deepEqual(first.form,[['model','gpt-transcribe'],['languages[]','uk'],['keywords[]','Підгорецький Маєток'],['keywords[]','Опал']]);
  assert.equal(first.name,'voice.m4a');assert.equal(first.type,'audio/mp4');assert.deepEqual(first.bytes,clip);
  staff.role='superadmin';
  const isom = Buffer.concat([box('ftyp','isom\0\0\0\0'),moov,box('mdat',Buffer.alloc(3_400_000-16-moov.length-8))]);
  const long = words.repeat(275);
  responses=[Response.json({text:long})];
  assert.deepEqual(await check(200,isom,{'content-length':'3400000'}),{text:long});
  assert.equal(uploads.length,2);
  responses=[Response.json({text:'  '})];await check(422);
  for (const failure of [privateError(),Response.json({text:4}),new Response('private'),new Error('private'),
      new DOMException('private','TimeoutError'),Response.json({error:{code:'unknown'}},{status:404}),
      Response.json({error:{code:'model_not_found'}},{status:400}),new Response('',{status:429})]) {
    const before=uploads.length;
    responses=[failure];await check(503);assert.equal(uploads.length,before+1);
  }
  const absent=()=>Response.json({error:{code:'model_not_found'}},{status:404});
  responses=[absent(),Response.json({text:words})];
  assert.deepEqual(await check(200),{text:words});
  assert.deepEqual(uploads.at(-1).form,[['model','gpt-4o-mini-transcribe'],['language','uk']]);
  const before=uploads.length;
  responses=[absent(),absent()];await check(503);assert.equal(uploads.length,before+2);
  for (const call of dbCalls) if (call!=='staff_roles') assert.deepEqual(call,['ops_take_ai_slot',{p_actor:actor}]);
  console.log('Transcription fixtures passed: staff, audio validation, byte caps, privacy, quota, Ukrainian, provider errors and fallback.');
})().catch(e=>{console.error(e);process.exitCode=1;});
