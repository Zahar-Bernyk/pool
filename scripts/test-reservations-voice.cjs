const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve, dirname} = require('node:path');
const ts = require('typescript');

// Keep the production role, quota identity, origin, body and response checks.
// Neither Supabase nor OpenAI should be contacted by this test.
const env = {VERCEL_ENV:'production', SUPABASE_SERVICE_ROLE_KEY:'fixture', OPENAI_API_KEY:'sk-test'};
const email = 'staff@example.test';
let req, active = true, role = 'superadmin', quota = {data:true}, remote, rpcCalls = [], calls = [];
const db = {
  auth:{getUser:async token=>({data:{user:token==='mobile-test' ? {email} : null}})},
  from: table=>{
    if(table!=='staff_roles') throw Error('unexpected table');
    return {select(){return this},eq(){return this},maybeSingle:async()=>({data:{email,role,active}})};
  },
  rpc:async(...args)=>{rpcCalls.push(args); return quota},
};
const mocks = {
  'server-only':{},
  'next/headers':{headers:()=>req.headers},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>({auth:{getUser:async()=>({data:{user:{email}}})}})},
};
const mockFetch = async(url, options)=>{ calls.push({url,...options});return remote(); };
const cache = new Map();
function load(file) {
  if(cache.has(file)) return cache.get(file);
  const localRequire = name=>{
    if(Object.hasOwn(mocks,name)) return mocks[name];
    if(name.startsWith('@/')) return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if(name.startsWith('.')) return load(resolve(dirname(file),name+'.ts'));
    return require(name);
  };
  const js = ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports = {};
  new Function('exports','require','process','fetch',js)(exports,localRequire,{env},mockFetch);
  cache.set(file,exports);
  return exports;
}

const {POST} = load(resolve(__dirname,'../app/api/reservations/calendar/voice/route.ts'));
const {journalActor} = load(resolve(__dirname,'../lib/reservations/auth.ts'));
const {journalHost:host} = load(resolve(__dirname,'../lib/reservations/types.ts'));
const base = {hotel:'manor', day:'2026-12-13'};
async function check(status, body=base, extra={}) {
  req = new Request('https://'+host+'/api/reservations/calendar/voice',{
    method:'POST',body:JSON.stringify(body),
    headers:{host,origin:'https://'+host,authorization:'Bearer mobile-test','content-type':'application/json',...extra},
  });
  const result = await POST(req);
  assert.equal(result.status,status);
  assert.match(result.headers.get('cache-control'),/no-store/);
  const reply = await result.json();
  assert.doesNotMatch(JSON.stringify(reply),/sk-test|staff@example|mobile-test|private-detail/);
  if (status!==200) assert.deepEqual(Object.keys(reply),['error']);
  return reply;
}

(async()=>{
  await check(404,base,{host:'other.example'});
  await check(403,base,{origin:'https://other.example'});
  await check(403,base,{origin:'http://'+host});
  await check(400,base,{'sec-fetch-site':'cross-site'});
  await check(401,base,{authorization:'',cookie:'staff-session=test'});
  await check(401,base,{authorization:'Bearer invalid'});
  active=false; await check(401); active=true;
  role='admin'; await check(403); role='superadmin';
  await check(400,{...base,day:'2026-02-29'});
  await check(400,{...base,hotel:'other'});
  await check(400,{...base,session:{instructions:'override'}});
  await check(400,{...base,day:'x'.repeat(2050)});
  env.OPENAI_API_KEY=''; await check(503); env.OPENAI_API_KEY='sk-test';
  assert.equal(rpcCalls.length,0);
  quota={data:false};await check(429);
  quota={error:{message:'private-detail'}};await check(503);
  quota={data:true};
  assert.equal(calls.length,0);
  const expires_at = Math.floor(Date.now()/1000)+60;
  const ok = {value:'ek_fixture',expires_at,session:{instructions:'private-detail'}};
  remote = ()=>Response.json(ok);
  assert.deepEqual(await check(200),{value:ok.value,expires_at,model:'gpt-realtime-2.1'});
  assert.deepEqual(rpcCalls.at(-1),['ops_take_ai_slot',{p_actor:journalActor(email)}]);
  const call = calls[0];
  assert.equal(call.url,'https://api.openai.com/v1/realtime/client_secrets');
  assert.equal(call.method,'POST');
  assert.equal(call.cache,'no-store');
  assert.equal(call.headers.Authorization,'Bearer sk-test');
  assert.doesNotMatch(call.body,/staff@example|mobile-test|sk-test/);
  const {expires_after,session:s} = JSON.parse(call.body);
  assert.deepEqual(expires_after,{anchor:'created_at',seconds:60});
  assert.equal(s.type,'realtime');
  assert.equal(s.model,'gpt-realtime-2.1');
  assert.deepEqual(s.output_modalities,['audio']);
  assert.match(s.instructions,/Підгорецький Маєток/);
  assert.match(s.instructions,/2026-12-13/);
  assert.match(s.instructions,/hotel_request/);
  assert.equal(s.tools.length,1);
  assert.equal(s.tools[0].name,'hotel_request');
  assert.deepEqual(s.tools[0].parameters.required,['prompt']);
  assert.equal(s.tools[0].parameters.properties.prompt.type,'string');
  assert.equal(s.tools[0].parameters.additionalProperties,false);
  const {input,output} = s.audio;
  assert.deepEqual(input.format,{type:'audio/pcm',rate:24000});
  assert.deepEqual(output.format,input.format);
  assert.equal(output.voice,'marin');
  assert.deepEqual(input.transcription,{model:'gpt-transcribe',language:'uk'});
  assert.equal(input.turn_detection.type,'server_vad');
  assert.equal(input.turn_detection.create_response,true);
  assert.equal(input.turn_detection.interrupt_response,true);
  env.OPS_REALTIME_MODEL='gpt-realtime-2.1-mini';
  assert.equal((await check(200,{...base,hotel:'opal'})).model,'gpt-realtime-2.1-mini');
  assert.match(calls.at(-1).body,/Опал/);
  remote=()=>Response.json({error:'private-detail'},{status:401}); await check(503);
  remote=()=>{throw Error('private-detail')}; await check(503);
  for(const wrong of [{value:'sk-test'},{expires_at:1},{expires_at:expires_at+600},{value:null}]) {
    remote=()=>Response.json({...ok,...wrong});await check(503);
  }
  console.log('Voice fixtures passed: staff/host/origin, quota, Realtime audio + tools, expiry, secret redaction and provider failures.');
})().catch(error=>{console.error(error);process.exitCode=1});
