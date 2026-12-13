const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const ts = require('typescript');

const env = {OPENAI_API_KEY:'fixture', OPS_OPENAI_MODEL:'fixture-model'};
let requests = 0, body, reply;
const fetch = async (url, options) => {
  requests++;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(options.method, 'POST');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.headers.Authorization, 'Bearer fixture');
  body = JSON.parse(options.body);
  assert.equal(body.store, false);
  assert.equal(body.text.format.strict, true);
  assert.equal(body.model, 'fixture-model');
  assert.doesNotMatch(options.body, /PRIVATE|fixture@email/);
  return reply;
};
function load(name) {
  const js = ts.transpileModule(readFileSync(resolve(__dirname,'../lib/ops',name+'.ts'),'utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  const exports = {};
  new Function('exports','require','process','fetch',js)(exports,
    dep => dep === 'server-only' ? {} : dep === './types' ? load('types') : assert.fail(dep), {env}, fetch);
  return exports;
}
const {shiftAdvice} = load('shift-advice');
const hotel = {hotel:'opal',total:7,free:1,arrivals:3,departures:1};
const day = '2026-12-13', through = '2026-12-20';
const shift = {day, through, hotels:[{...hotel, notes:'PRIVATE'}], events:2, email:'fixture@email',
  findings:[{title:'PRIVATE',detail:'PRIVATE',day,hotel:'opal',priority:'review',id:'PRIVATE'}]};
const response = (priority,status='completed')=>Response.json({status,
  output:[{content:[{type:'output_text',text:JSON.stringify({priority})}]}]});
const priorities = ()=>body.text.format.schema.properties.priority.enum;
(async()=>{
  reply = response('opal_arrivals');
  assert.match(await shiftAdvice(shift), /Опал.+3 заїзди/);
  assert.deepEqual(JSON.parse(body.input),{day,through,hotels:[hotel],events:2,urgent:0,review:1});
  assert.ok(!priorities().includes('orders'));
  reply = response('orders');
  assert.match(await shiftAdvice({...shift,orders:11}),/11 замовлень/);
  assert.equal(JSON.parse(body.input).orders,11);

  const urgent = {...shift,findings:[{...shift.findings[0],priority:'urgent'}]};
  reply = response('urgent');
  assert.match(await shiftAdvice(urgent),/1 термінове попередження/);
  assert.deepEqual(priorities(),['urgent']);
  reply = response('events');
  await assert.rejects(shiftAdvice(urgent));
  reply = response('routine');
  assert.match(await shiftAdvice({...shift,findings:[],events:0,
    hotels:[{...hotel,free:7,arrivals:0,departures:0}]}),/завтрашні/);

  for (reply of [response('cancel'),response('orders'),response('events','incomplete'),
    Response.json({status:'completed',output:[]}),new Response('PRIVATE',{status:429})]) {
    await assert.rejects(shiftAdvice(shift),e=>!e.message.includes('PRIVATE'));
  }
  const calls=requests;
  for (const bad of [{day:'PRIVATE'},{through:'PRIVATE'},{events:NaN},{orders:'PRIVATE'},
    {hotels:[{...hotel,hotel:'PRIVATE'}]},{hotels:[{...hotel,free:8}]},{hotels:[{...hotel,arrivals:'PRIVATE'}]}]) {
    await assert.rejects(shiftAdvice({...shift,...bad}));
  }
  delete env.OPENAI_API_KEY;
  await assert.rejects(shiftAdvice(shift));
  assert.equal(requests,calls);
  console.log('PASS shift advice: aggregate input only, role scoping, verified Ukrainian responses, priority and provider failures.');
})().catch(error=>{console.error(error);process.exitCode=1});
