const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve,dirname}=require('node:path');
const ts=require('typescript');
const root=resolve(__dirname,'..'),cache=new Map(),sent=[];
const contact='Sensitive fixture from booking registry';
const hotel='manor';
const rooms=[{hotel,number:21,capacity:2,description:'Окремі'},{hotel,number:22,capacity:2,description:'Окремі'},
  {hotel,number:23,capacity:3,description:'Окремі'},{hotel,number:24,capacity:2,description:'Окремі'},
  {hotel,number:901,capacity:4,display_name:'Будиночок 1',description:'Окремі'}];
const person=(room,id,guests)=>({id,room,kind:'booking',check_in:'2026-12-27',check_out:'2027-01-02',guests,note:contact,version:1,sharing:'private'});
const a=person(21,'00000000-0000-0000-0000-000000000001',['Петренко Марія','Коваль Олена']);
const b=person(22,'00000000-0000-0000-0000-000000000002',['Бойко Іван']);
const cal={rooms,entries:[a,b],aiEnabled:true};
let role='editor',reply,rangeArgs=[];
const mocked={
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async()=>({data:true})})},
  '@/lib/ops/server':{
    getCalendarUser:async()=>({id:'fixture',role}),opsInput:async r=>r.json(),
    opsJson:(body,status=200)=>Response.json(body,{status}),
    loadCalendarRange:async(...a)=>{rangeArgs.push(a);return cal;},
  }
};
async function fetchProvider(url,r){
  assert.equal(url,'https://api.openai.com/v1/responses');
  const data=JSON.parse(r.body);assert.equal(data.store,false);sent.push(data);
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(reply)}]}]});
}
function load(file){
  const p=resolve(root,file);
  if(cache.has(p))return cache.get(p);
  const exports={};
  const req=n=>Object.hasOwn(mocked,n)?mocked[n]:n.startsWith('@/')?load(n.slice(2)+'.ts'):n.startsWith('.')?load(resolve(dirname(p),n+'.ts')):require(n);
  const code=ts.transpileModule(readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require','process','fetch',code)(exports,req,{env:{OPENAI_API_KEY:'test-only'}},fetchProvider);
  cache.set(p,exports);return exports;
}
const {buildPlan,isBatchPrompt,planningWindow}=load('lib/ops/batch.ts');
const {POST}=load('app/api/ops/plan/route.ts');
const req=(body)=>POST(new Request('https://fixture.example/api/ops/plan',{method:'POST',body:JSON.stringify({hotel,month:'2026-12',...body})}));
const move=(guests,room,opts={})=>({kind:'move',guests,room,...opts});
const book=(guests,opts={})=>({kind:'new',guests,check_in:'2026-12-31',check_out:'2027-01-03',auto_room:true,...opts});
(async()=>{
  assert.ok(isBatchPrompt('Пересели Бойка і Петренко'));
  assert.equal(planningWindow('2026-12',[{check_out:'2027-01-03'}]).end,'2027-01-04');
  const swap=buildPlan([move(['Петренко'],22,{whole_booking:true}),move(['Бойко'],21)],cal,'2026-12','Петренко та Бойко',false);
  assert.deepEqual(swap.lines.map(l=>[l.before.room,l.change.room]),[[21,22],[22,21]]);
  assert.deepEqual(swap.lines[0].change.guests,a.guests);
  const split=buildPlan([move(['Коваль'],24)],cal,'2026-12','Пересели Коваль',false);
  assert.deepEqual(split.lines.map(l=>[l.change.action,l.change.room,l.change.guests]),[['edit',21,['Петренко Марія']],['book',24,['Коваль Олена']]]);
  const dup=buildPlan([move(['Бойко'],24)],{...cal,entries:[a,b,{...b,id:'other',room:23}]},'2026-12','Пересели Бойко',false);
  assert.equal(dup.lines.length,0);assert.match(dup.issues[0],/кілька/);
  const plan=buildPlan([book(['Гість А']),book(['Гість Б','Гість В','Гість Г']),book(['Вигаданий'])],cal,'2026-12','Гість А; Гість Б; Гість В; Гість Г',false);
  assert.deepEqual(plan.lines.map(l=>l.change.room),[23,24]);assert.equal(plan.issues.length,1);
  const invalidCancel=buildPlan([{kind:'cancel',guests:['Коваль']}],cal,'2026-12','Скасуй Коваль',false);
  assert.equal(invalidCancel.lines.length,0);
  const jpeg='data:image/jpeg;base64,/9j/AA==';
  reply={status:'plan',rows:[book(['Фотосписок Гість'],{room:24})],issues:['Нечіткий рядок']};
  const photo=await (await req({photo:jpeg})).json();
  assert.equal(photo.lines[0].change.room,24);assert.equal(photo.issues[0],'Нечіткий рядок');
  assert.equal(sent.at(-1).input[0].content[1].type,'input_image');
  assert.equal(sent.at(-1).input[0].content[1].image_url,jpeg);
  assert.doesNotMatch(JSON.stringify(sent.at(-1)),/Петренко|Коваль|Sensitive fixture/);
  assert.equal(rangeArgs.at(-1)[2],'2027-01-04');
  reply={status:'plan',rows:[{kind:'cancel',guests:['Бойко']}],issues:[]};
  assert.equal((await(await req({photo:jpeg})).json()).lines.length,0);
  assert.equal((await req({photo:'https://untrusted.example/image'})).status,400);
  role='viewer';assert.equal((await req({photo:jpeg})).status,403);
  console.log('Verified batch swaps, one-guest moves, ambiguous matches, compact assignment, guest-name grounding, vision request shape and permissions with synthetic fixtures.');
})().catch(e=>{console.error(e);process.exitCode=1});
