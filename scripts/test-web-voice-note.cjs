// Offline tests. No audio, account or token from the app is used here.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const ts = require('typescript');
const env = {VERCEL_ENV:'production', OPENAI_API_KEY:'test-key'};
const host = 'admin.example.test';
const staff = {email:'staff@example.test',role:'superadmin'};
let user = staff, slot = {data:true}, allowed = true, calls = 0;
let providerResponse;
const uploads = [];
const mocks = {
  '@/lib/reservations/auth':{
    journalStaff:async req => req.headers.get('host') === host ? user : null,
    journalActor:email => { assert.equal(email, staff.email); return 'test-actor'; },
  },
  '@/lib/ops/server':{ opsJson:(body,status=200) => Response.json(body,{status}) },
  '@/lib/rate-limit':{allow(key,n) {
    assert.equal(key,'transcribe:test-actor');assert.equal(n,8);
    return allowed;
  }},
  '@/lib/supabase/admin':{createAdminClient:() => ({
    async rpc(name,args) {
      assert.equal(name,'ops_take_ai_slot');
      assert.deepEqual(args,{p_actor:'test-actor'});
      calls++;
      return slot;
    },
  })},
};
const source = readFileSync(resolve(__dirname,'../app/api/reservations/voice-note/route.ts'),'utf8');
const js = ts.transpileModule(source,{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const route = {};
new Function('exports','require','process','fetch',js)(route,key=>mocks[key],{env},async (url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.equal(options.cache,'no-store');
  assert.deepEqual(options.headers,{Authorization:'Bearer test-key'});
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.body.get('language'),'uk');
  uploads.push(options.body.get('file'));
  if (providerResponse instanceof Error) throw providerResponse;
  return providerResponse;
});

const cluster = Buffer.from('1f43b675','hex');
const webm = Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.from('webm A_OPUS'),cluster,Buffer.alloc(24)]);
function box(name,body) {
  const data = Buffer.from(body);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8+data.length);
  header.write(name,4);
  return Buffer.concat([header,data]);
}
const mp4 = Buffer.concat([box('ftyp','iso5    '),box('moov','soun mp4a'),box('moof','test'),box('mdat','test')]);
const mp4Type = {'content-type':'audio/mp4'};
async function check(status,body=webm,headers={},signal) {
  const req = new Request('https://'+host+'/api/reservations/voice-note',{
    method:'POST',headers:{host,origin:'https://'+host,'content-type':'audio/webm','sec-fetch-site':'same-origin',...headers},
    body,signal,duplex:'half',
  });
  const response = await route.POST(req);
  assert.equal(response.status,status);
  const data = await response.json();
  if(status!==200) {
    assert.deepEqual(Object.keys(data),['error']);
    assert.doesNotMatch(data.error,/private|test-|staff@/);
  }
  return data;
}

(async()=>{
  for(const h of [{origin:''},{origin:'http://'+host},{origin:'https://else.example.test'},
      {'sec-fetch-site':'same-site'},{'sec-fetch-site':'cross-site'},{authorization:'Bearer test-key'}]) {
    await check(403,webm,h);
  }
  user = null;await check(401);
  user = {...staff,role:'admin'};await check(403);
  user = staff;
  await check(415,webm,{'content-type':'audio/wav'});
  await check(415,webm,{'content-encoding':'gzip'});
  await check(400,webm,mp4Type);
  await check(400,mp4);
  await check(400,mp4.subarray(0,-3),mp4Type);
  await check(400,Buffer.concat([mp4,box('moov','vide')]),mp4Type);
  const video = Buffer.from(webm);video.write('V_VP9',9);
  await check(400,video);
  await check(400,webm.subarray(0,15));
  await check(400,Buffer.alloc(100));
  await check(400,webm,{},AbortSignal.abort());
  await check(400,webm,{'content-length':'a'});
  await check(400,webm,{'content-length':String(webm.length+1)});
  await check(413,webm,{'content-length':'3400001'});
  await check(413,webm,{'content-length':'4'});
  let cancelled = false;
  await check(413,new ReadableStream({
    start(c){c.enqueue(webm);c.enqueue(Buffer.alloc(3_400_000));},
    cancel(){cancelled=true;},
  }));
  assert.ok(cancelled);
  allowed = false;await check(429);allowed = true;
  assert.equal(calls,0);
  slot = {error:'private'};await check(503);
  slot = {data:false};await check(429);
  slot = {data:true};
  assert.equal(uploads.length,0);

  const words = 'Скільки вільних номерів?';
  for(const [audio,headers,filename] of [[webm,{},'voice.webm'],[mp4,mp4Type,'voice.m4a']]) {
    providerResponse = Response.json({text:'  '+words+'  ',metadata:'private'});
    assert.deepEqual(await check(200,audio,headers),{text:words});
    const file = uploads.at(-1);
    assert.equal(file.name,filename);
    assert.equal(file.type,headers['content-type'] || 'audio/webm');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),audio);
  }
  providerResponse = Response.json({text:' '});await check(422);
  providerResponse = Response.json({error:'private'},{status:429});await check(429);
  providerResponse = new Error('private');await check(503);
  assert.equal(uploads.length,5);
  console.log('Browser voice note tests passed: cookie roles, origin, formats, size, quota, privacy, transcript.');
})().catch(error=>{console.error(error);process.exitCode=1;});
