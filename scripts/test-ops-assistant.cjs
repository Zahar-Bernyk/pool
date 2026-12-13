const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve,dirname}=require('node:path');
const ts=require('typescript');
const root=resolve(__dirname,'..'),cache=new Map(),seen=[];
const room=(number,capacity,display_name)=>({hotel:'manor',number,capacity,display_name,description:'Тестовий номер'});
const rooms=[room(21,2),room(22,2),room(23,4),room(901,3,'Будиночок 1')];
const entry=(room,check_in,check_out,kind='booking')=>({room,check_in,check_out,kind,guests:['Фіктивний гість'],note:'Приватна примітка',sharing:'private',version:1});
const entries=[
  entry(21,'2026-12-31','2027-01-04'),entry(901,'2027-01-01','2027-01-02','closed'),
  entry(22,'2026-12-29','2026-12-31'),
];
const calendar={rooms,entries,aiEnabled:true};
let role='editor',reads=0,rangeCalls=[],mode='availability',decision='hotel_question',start='2026-12-31',end='2027-01-02';
const mocked={
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async()=>({data:true})})},
  '@/lib/ops/server':{
    getCalendarUser:async()=>({id:'fixture',role}),
    loadCalendar:async()=>{reads++;return calendar;},
    loadCalendarRange:async(...args)=>{rangeCalls.push(args);return calendar;},
    opsInput:async r=>r.json(),
    opsJson:(body,status=200)=>Response.json(body,{status}),
  },
};
const mockFetch=async(url,request)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const value=JSON.parse(request.body);
  assert.equal(value.store,false);
  const name=value.text.format.name;
  seen.push(JSON.parse(value.input));
  const reply=name==='hotel_ops_scope'
    ?{decision,read_mode:mode,range_start:start,range_end:end,guest_count:null}
    :{action:'book',message:'Чернетка',target:null,room:null,check_in:start,check_out:end,
      guests:['Приклад А','Приклад Б'],sharing:'private',note:null,reopen:false,pick_room:true};
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(reply)}]}]});
};
function load(file){
  const filePath=resolve(root,file);
  if(cache.has(filePath))return cache.get(filePath);
  const exports={};
  const req=name=>{
    if(Object.hasOwn(mocked,name))return mocked[name];
    if(name.startsWith('@/'))return load(name.slice(2)+'.ts');
    if(name.startsWith('.'))return load(resolve(dirname(filePath),name+'.ts'));
    return require(name);
  };
  const js=ts.transpileModule(readFileSync(filePath,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require','process','fetch',js)(exports,req,{env:{OPENAI_API_KEY:'fixture-only'}},mockFetch);
  cache.set(filePath,exports);
  return exports;
}
const {POST}=load('app/api/ops/ai/route.ts');
const {assistantRange,chooseVacantRoom,vacantRooms}=load('lib/ops/availability.ts');
const run=async prompt=>POST(new Request('http://fixture.test/api/ops/ai',{method:'POST',body:JSON.stringify({
  hotel:'manor',month:'2026-12',day:'2026-12-29',prompt,
})}));
(async()=>{
  assert.equal(assistantRange('2027-02-29','2027-03-03'),null);
  assert.equal(assistantRange('2026-01-01','2026-07-01'),null);
  const valid=assistantRange(start,end);
  assert.deepEqual(vacantRooms(calendar,valid,2).map(r=>r.number),[22,23]);
  assert.equal(chooseVacantRoom(vacantRooms(calendar,valid,2),2).number,22);
  const free=await(await run('Які номери вільні з 31 грудня до 2 січня?')).json();
  assert.deepEqual(rangeCalls.pop(),['manor',start,end,false]);
  assert.match(free.message,/№22.*№23/);
  assert.doesNotMatch(free.message,/№21|Будиночок 1|Фіктивний/);
  assert.equal(free.proposal,null);assert.equal(seen.length,1);assert.equal(reads,0);
  mode='movements';
  const moves=await(await run('Заїзди й виїзди на ці дати')).json();
  assert.deepEqual(rangeCalls.pop(),['manor',start,end,true]);
  assert.match(moves.message,/Виїзди \(1\): 31.12 №22/);
  assert.doesNotMatch(moves.message,/Фіктивний гість|Приватна примітка/);
  mode='other';decision='booking_change';
  const auto=await(await run('Підбери будь-який номер для Приклад А і Приклад Б')).json();
  assert.equal(auto.proposal.room,22);assert.equal(auto.proposal.reopen,false);
  assert.equal(auto.review.roomName,'№22');
  assert.equal(JSON.stringify(seen).includes('Фіктивний гість'),false);
  const outside=await(await run('Яка погода завтра?')).json();
  assert.equal(outside.scope,'outside');
  role='viewer';assert.equal((await run('Які номери вільні?')).status,403);
  console.log('Verified date ranges across months, next-day checkout, anonymous occupancy, real-room selection and role restrictions using fixtures.');
})().catch(e=>{console.error(e);process.exitCode=1});
