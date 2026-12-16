// Synthetic stays only. Execute real matching and mobile proposal handling offline.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve,dirname}=require('node:path');
const ts=require('typescript');
const day='2026-12-16';
const rooms=[23,31,43].map(number=>({hotel:'manor',number,capacity:2,description:'Тест'}));
const source={id:'bbbbbbbb-0000-4000-8000-000000000001',version:8,kind:'booking',room:23,
  guests:['Тестенко Андрій Вигаданович'],note:'PRIVATE SOURCE',sharing:'men',check_in:'2026-12-14',check_out:'2026-12-22'};
const companion={...source,id:'bbbbbbbb-0000-4000-8000-000000000002',room:43,version:5,
  guests:['Гайовський Богдан Тестович'],note:'PRIVATE OTHER',check_in:'2026-12-15'};
const second={...source,id:'bbbbbbbb-0000-4000-8000-000000000003',room:31};
const board=(...entries)=>({rooms,entries,aiEnabled:true});
const correction='Тестенко Андрій, який мав проживати в 23 номері, він проживає в 43 номері разом з Гайовським Богданом. Зміняйте на 23 номер вільний.';
const command='Пересели Тестенка Андрія з 23 номера в номер 43';
const ambiguous='Пересели Тестенка у №43';
const privateFields=/PRIVATE|Вигаданович|Тестович|bbbbbbbb-/u;
let testScope={}, testDraft={};
let calendar=board(source,companion), otherMonth=[], user={id:'test-user',restricted:false,role:'editor'};
const cache=new Map(),calls=[],remote=[];
const mocks={
  '@/lib/ops/server':{
    getCalendarUser:async()=>user,opsInput:r=>r.json(),
    opsJson:(value,status=200)=>Response.json(value,{status}),
    loadCalendar:async()=>calendar,loadCalendarRange:async()=>board(...calendar.entries,...otherMonth),
  },
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async name=>{calls.push(name);return {data:true}}})},
};
async function model(url,request){
  assert.equal(url,'https://api.openai.com/v1/responses');
  const body=JSON.parse(request.body);
  remote.push(body);
  const answer=body.text.format.name==='hotel_ops_scope'
    ?{decision:'booking_change',read_mode:'other',guest_filter:null,guest_count:null,range_start:null,range_end:null,...testScope}
    :{action:'edit',target:'R1',room:43,check_in:'2026-12-01',check_out:'2026-12-30',guests:['Інший Гість'],
      sharing:'private',note:'Змінена примітка',reopen:true,pick_room:false,message:'Перевірте чернетку.',...testDraft};
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
}
function load(file){
  if(cache.has(file))return cache.get(file);
  function localRequire(name){
    if(Object.hasOwn(mocks,name))return mocks[name];
    if(name.startsWith('@/'))return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if(name.startsWith('.'))return load(resolve(dirname(file),name+'.ts'));
    return require(name);
  }
  const {outputText}=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  const out={};
  new Function('exports','require','process','fetch',outputText)(out,localRequire,{env:{OPENAI_API_KEY:'fixture'}},model);
  cache.set(file,out);
  return out;
}
const {detectTransfer,transferIssue,guestIdentity,mentionsRoom,recentCommands}=load(resolve(__dirname,'../lib/ops/matching.ts'));
const {POST}=load(resolve(__dirname,'../app/api/ops/ai/route.ts'));
async function ask(prompt,status=200,history=[]){
  const res=await POST(new Request('https://fixture.test/api/reservations/calendar/ai',{
    method:'POST',headers:{authorization:'Bearer fixture'},body:JSON.stringify({hotel:'manor',month:'2026-12',day,prompt,widgets:true,history}),
  }));
  assert.equal(res.status,status,prompt);
  return res.json();
}
(async()=>{
  const before=structuredClone(calendar);
  const repeats=board(source,{...second,check_in:'2026-12-27',check_out:'2026-12-31'});
  assert.ok(guestIdentity(source.guests[0],'Андрія Тестенка'));
  assert.ok(guestIdentity(companion.guests[0],'Гайовським Богданом'));
  assert.ok(guestIdentity('Гайова Мар’яна','Гайову Марʼяну'));
  for(const name of ['Тест','Тестенк','Тестенка Мирона','Тестенка Тестенка','Андрій'])
    assert.equal(guestIdentity(source.guests[0],name),false,name);
  for(const phrase of ['№23','в 23 номері','у 23-му номері','в номері 23','з номера 23'])
    assert.ok(mentionsRoom(rooms[0],phrase),phrase);
  for(const phrase of ['№230','123 номер','на 23.12','номер 23.12'])
    assert.equal(mentionsRoom(rooms[0],phrase),false,phrase);
  assert.deepEqual(recentCommands({history:['1','2','3','4','5']}),['2','3','4','5']);
  assert.deepEqual(recentCommands({history:['раніше','Яка погода?','у №23']}),['у №23']);
  assert.deepEqual(recentCommands({previous:'  Попередній запит  '}),['Попередній запит']);
  const find=(phrase,fixture=calendar)=>detectTransfer(phrase,fixture,day);
  for(const phrase of [correction,command,'Переселіть Андрія Тестенка із номера 23 у 43 номер',
    'Пересели Тестенка Андрія Вигадановича з 23 номера в номер 43',
    'Пересели Тестенка Андрія з №23 у №43','Пересели Тестенка Андрія у номер 43'])
    assert.deepEqual(find(phrase),{entry:source,room:43},phrase);
  assert.deepEqual(find('Пересели Тестенка у №43 зараз',repeats),{entry:source,room:43});
  for(const [phrase,fixture] of [
    [ambiguous,board(source,second,companion)],
    [ambiguous,repeats],
    ['Пересели Тестенка Андрія Миколайовича з 23 номера в номер 43',calendar],
    [command.replace('Андрія','Мирона'),calendar],
    [correction.replace('Богданом','Мироном'),calendar],
    [correction,board(source,{...companion,check_in:source.check_out,check_out:'2026-12-28'})],
  ]){
    const result=find(phrase,fixture);
    assert.ok(result?.question&&!result.entry,phrase);
    assert.doesNotMatch(result.question,privateFields);
  }
  assert.equal(find(command,board({...source,origin:'web'}))?.entry,undefined);
  assert.equal(find(command,board({...source,guests:[...source.guests,'Ще Гість']}))?.entry,undefined);
  for(const phrase of ['Не пересели Тестенка з №23 у №43',command+' з 21.12',command+' і продовж до завтра',
    'Пересели Мирона Тестенка з 23 номера в номер 43','Пересели Тестенка Андрія і Лісового Івана з 23 номера в номер 43'])
    assert.equal(find(phrase)?.entry,undefined,phrase);
  // Overnight boundaries and a third guest joining for just one night.
  assert.equal(transferIssue(source,43,board(source,{...companion,sharing:'private',check_out:source.check_in,check_in:'2026-12-10'})),undefined);
  const busy={...second,room:43,check_in:'2026-12-19',check_out:'2026-12-20'};
  assert.match(transferIssue(source,43,board(source,companion,busy)),/19\.12/);
  for(const other of [{sharing:'private'},{sharing:'women'},{kind:'closed'},{origin:'web'}])
    assert.ok(transferIssue(source,43,board(source,{...companion,...other})));
  assert.deepEqual(calendar,before);
  const expected={action:'edit',id:source.id,version:source.version,room:43,check_in:source.check_in,check_out:source.check_out,
    guests:source.guests,note:source.note,sharing:source.sharing,reopen:false};
  const response=await ask(correction);
  assert.deepEqual(response.proposal,expected,response.message);
  assert.equal(response.review.before.room,23);
  assert.equal(response.review.roomName,'№43');
  assert.doesNotMatch(JSON.stringify(response),/PRIVATE OTHER|Тестович/);
  assert.deepEqual(calendar,before);
  for(const prompt of [command.replace('Андрія','Мирона'),'Пересели Мирона Тестенка з 23 в 43',correction.replace('Богданом','Мироном')])
    assert.equal((await ask(prompt)).proposal,null,prompt);
  for(const prompt of ['Пересели Тестенка Андрія з №21 у №43','Пересели Тестенка Андрія і Лісового Івана з 23 номера в номер 43','Не пересели Тестенка з №23 у №43','Зміни кімнату для Тестенка Мирона на №43'])
    assert.equal((await ask(prompt)).proposal,null,prompt);
  calendar=board(source,companion,second);
  assert.equal((await ask(ambiguous)).proposal,null);
  // A later web booking outside the open month also blocks the move.
  calendar=board({...source,check_out:'2027-01-03'});
  otherMonth=[{...busy,origin:'web',check_in:'2027-01-01',check_out:'2027-01-02'}];
  assert.equal((await ask(command)).proposal,null);
  otherMonth=[];
  // The model must not overwrite fields the user did not request.
  calendar=board(source,companion);
  assert.deepEqual((await ask('Зміни кімнату для Тестенка Андрія на №43')).proposal,expected);
  testScope={decision:'change_follow_up'};
  const confirmed=await ask('Так, у №43',200,[correction.replace('Богданом','Мироном')]);
  assert.deepEqual(confirmed.proposal,expected);
  assert.equal(confirmed.usedHistory,true);
  testDraft={check_out:'2026-12-24',room:null};
  const longer=await ask('До 24.12',200,['Знайди Тестенка','Продовж його бронювання']);
  assert.equal(longer.proposal.check_in,source.check_in);
  assert.equal(longer.proposal.check_out,'2026-12-24');
  assert.equal(longer.proposal.room,source.room);
  testScope={decision:'hotel_question',read_mode:'bookings',guest_filter:'Тестенко Андрій'};
  const byName=await ask('Коли заїзд Тестенка Андрія?');
  assert.equal(byName.widget.start,'2026-12-01');
  assert.equal(byName.widget.total,1);
  assert.equal(byName.widget.items[0].room,23);
  testScope.guest_filter=null;
  const inRoom=await ask('Хто живе в 43 номері?');
  assert.equal(inRoom.widget.start,day);
  assert.equal(inRoom.widget.total,1);
  assert.equal(inRoom.widget.items[0].room,43);
  const invalid=await ask('Хто живе в 43 номері 31.02?');
  assert.equal(invalid.widget,undefined);
  testScope={};
  assert.ok(remote.every(body=>body.store===false));
  assert.doesNotMatch(JSON.stringify(remote),privateFields);
  assert.ok(calls.length&&calls.every(name=>name==='ops_take_ai_slot'),'Preparing a proposal must never mutate a stay');
  const count=remote.length;
  user={...user,role:'viewer'};await ask(command,403);
  user=null;await ask(command,401);
  user=undefined;await ask(command,503);
  assert.equal(remote.length,count);
  console.log('Ukrainian transfers, ambiguity, occupancy, private data and confirmation-only mobile proposals passed.');
})().catch(error=>{console.error(error);process.exitCode=1});
