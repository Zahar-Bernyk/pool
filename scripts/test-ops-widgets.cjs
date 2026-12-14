const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve,dirname} = require('node:path');
const ts = require('typescript');

const root=resolve(__dirname,'..');
const hotel='manor', start='2026-12-13', end='2026-12-14', id='88888888-8888-4888-b888-888888888888';
const room=(number,capacity,display_name)=>({hotel,number,capacity,display_name,description:'Два ліжка'});
const stay=(room,check_in,check_out,name,more={})=>({
  room,check_in,check_out,id,guests:[name],sharing:'private',version:4,kind:'booking',note:'SECRET_NOTE',...more,
});
const calendar={
  rooms:[room(21,2),room(22,2),room(23,2),room(24,2),room(25,2),room(901,3,'Будиночок 1')],
  entries:[
    stay(21,'2026-12-10',start,'Expired'),
    stay(22,'2026-12-11',end,'Проба Олена'),
    stay(23,start,'2026-12-16','Фіктивний Іван'),
    stay(24,start,end,'Hidden',{kind:'closed'}),
    stay(25,start,end,'WebContact',{origin:'web'}),
    stay(901,end,'2026-12-15','Future'),
  ],
  aiEnabled:true,
};
const opal={
  rooms:[{...room(1,1),hotel:'opal'}],
  entries:[stay(1,start,end,'Пробна Марʼяна')],
  aiEnabled:true,
};
const mobile='/api/reservations/calendar/ai';
let role='editor', user=true, mode='availability', filter=null, count=null, asked=[], rangeCalls=[];
let quota=true, quotaCalls=0;
const mappings={
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async name=>{
    assert.equal(name,'ops_take_ai_slot'); quotaCalls++; return {data:quota};
  }})},
  '@/lib/ops/server':{
    getCalendarUser:async r=>user ? {id:'actor',role,...(new URL(r.url).pathname===mobile?{restricted:role!=='editor'}:{})} : null,
    loadCalendarRange:async(...args)=>{rangeCalls.push(args);return args[0]==='opal'?opal:calendar},
    opsInput:async r=>r.json(),
    opsJson:(body,status=200)=>Response.json(body,{status}),
  },
};
const deskCalls=[];
let mockClientReply;
const mockFetch=async(url,request)=>{
  const payload=JSON.parse(request.body);
  if(url.startsWith('/')){
    // A prompt can read or propose, never call a mutation route.
    assert.ok([mobile, '/api/reservations/calendar/plan', '/api/reservations/ai'].includes(url));
    assert.equal(request.credentials,'same-origin');
    assert.equal(request.method,'POST');
    deskCalls.push({url, payload});
    if(mockClientReply)return Response.json(mockClientReply);
    return POST(new Request('https://example.test'+url,{method:'POST',body:request.body,
      headers:{...request.headers,'sec-fetch-site':'same-origin'}}));
  }
  assert.equal(payload.text.format.name,'hotel_ops_scope');
  asked.push(payload.input);
  const scope={decision:'hotel_question',read_mode:mode,guest_filter:filter,guest_count:count,range_start:start,range_end:end};
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(scope)}]}]});
};
const cache=new Map();
function load(file){
  const path=resolve(root,file);
  if(cache.has(path))return cache.get(path);
  const exports={};
  const req=name=>{
    if(Object.hasOwn(mappings,name))return mappings[name];
    if(name.startsWith('@/'))return load(name.slice(2)+'.ts');
    if(name.startsWith('.'))return load(resolve(dirname(path),name+'.ts'));
    return require(name);
  };
  const js=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require','process','fetch',js)(exports,req,{env:{OPENAI_API_KEY:'fixture'}},mockFetch);
  cache.set(path,exports);
  return exports;
}
const {POST}=load('app/api/ops/ai/route.ts');
const {bookingDay,calendarAnswer}=load('lib/ops/widgets.ts');
const {todayKyiv,addDays}=load('lib/ops/types.ts');
async function request(prompt, {path=mobile,bearer=true,widgets=true,status=200,body={},headers={}}={}){
  const res=await POST(new Request('https://example.test'+path,{
    method:'POST',headers:bearer?{authorization:'Bearer fixture'}:headers,
    body:JSON.stringify({hotel,month:'2026-12',day:start,prompt,widgets,...body}),
  }));
  assert.equal(res.status,status);
  const data=await res.json();
  assert.doesNotMatch(JSON.stringify(data),/SECRET_NOTE|WebContact|Hidden/);
  assert.doesNotMatch(data.message??'',/Проба|Фіктивний|Expired|Future|88888888/);
  return data;
}
(async()=>{
  const oldVoice='Користувач звернувся усно: «перевір бронювання підгорецькому маєтку на сьогодні». Контекст: сьогодні в Києві 2026-12-13. У шахматці вибрана дата 2026-12-13. Ідентифікатор бронювання, прізвище гостя чи номер не названо.';
  const oldRetry='Повторний запит користувача: потрібно перевірити всі бронювання на сьогодні у «Підгорецькому маєтку». Контекст: сьогодні в Києві 2026-12-13. Попередня спроба повернула помилку для номера 22.';
  for(const text of ['Бронювання на сьогодні','Покажи всі бронювання на сьогодні!','Які є бронювання сьогодні?',
    'Перевір бронювання підгорецькому маєтку на сьогодні','Покажи список усіх бронювань на сьогодні',
    'Перевір бронювання в Опалі на сьогодні.',oldVoice,oldRetry]){
    assert.equal(bookingDay(text,start),start);
  }
  assert.equal(bookingDay('Покажи бронювання в Опалі на сьогодні',start,'manor'),undefined);
  assert.equal(bookingDay(oldVoice,start,'opal'),undefined);
  assert.equal(bookingDay('Перевір бронювання на 2026-12-13',end),start);
  assert.equal(bookingDay('Перевір бронювання на 2026-02-31',end),undefined);
  assert.equal(bookingDay('Броні на завтра',start),end);
  assert.equal(bookingDay('Бронювання на завтра','2026-12-31'),'2027-01-01');
  for(const text of ['Скасуй бронювання на сьогодні','Вільні номери на сьогодні','Погода та бронювання на сьогодні',
    'Перевір бронювання Підгорецькому маєтку для Проба на сьогодні', 'Перевір бронювання №23 на сьогодні',
    oldVoice.replace('перевір','скасуй'),oldVoice.replace('бронювання підгорецькому','бронювання Проба підгорецькому')]){
    assert.equal(bookingDay(text,start),undefined);
  }
  const today=await request('Бронювання на сьогодні');
  assert.equal(today.widget.kind,'bookings');
  assert.equal(today.widget.start,todayKyiv());
  assert.equal(today.widget.end,addDays(todayKyiv(),1));
  for(const text of [oldVoice, oldRetry]) {
    const reply=await request(text,{body:{previous:'Знайди бронювання Проба в номері 22'}});
    assert.deepEqual(reply.widget,today.widget);
  }
  assert.equal(asked.length,0);
  const direct={mode:'bookings',start,end};
  const read=async(change={},prompt=oldVoice)=>request(prompt,{body:{
    voice_read:{...direct,...change},previous:'Прізвище Проба, номер 22'
  }});
  const all=await read({},oldRetry);
  assert.equal(all.proposal,null);
  assert.equal(quotaCalls,4);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,false]);
  assert.deepEqual(all.widget.items.map(i=>i.room),[22,23,25]);
  assert.deepEqual(all.widget.items[2].guests,[]);
  assert.equal(all.widget.items[2].id,undefined);
  assert.deepEqual((await read({guest:'Проба Олена'})).widget.items.map(i=>i.room),[22]);
  assert.equal((await read({guest:'Проба Іван'})).widget.total,0);
  const web=await read({guest:'WebContact'});
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,false,true]);
  assert.deepEqual(web.widget.items,[all.widget.items[2]]);
  assert.doesNotMatch(JSON.stringify(web),/WebContact|88888888|SECRET_NOTE/);
  assert.equal((await read({room:23,guest:'Проба'})).widget.total,0);
  assert.deepEqual((await read({room:23})).widget.items.map(i=>i.room),[23]);
  assert.equal((await read({room:99})).scope,'clarify');
  assert.deepEqual((await read({mode:'arrivals'})).widget.items.map(i=>i.room),[23,25]);
  assert.deepEqual((await read({mode:'departures'})).widget.items.map(i=>i.room),[21]);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,true]);
  assert.equal((await read({mode:'movements'})).widget.total,3);
  assert.deepEqual((await read({mode:'availability',count:3})).widget.items.map(i=>i.room),[901]);
  assert.equal((await read({mode:'availability',room:901})).widget.items[0].label,'Будиночок 1');
  const opalMatch=await request('Знайди гостю',{body:{hotel:'opal',voice_read:{...direct,room:1,guest:'Мар’яна'}}});
  assert.equal(opalMatch.widget.hotel,'opal');
  assert.deepEqual(opalMatch.widget.items.map(i=>i.room),[1]);
  assert.doesNotMatch(opalMatch.message,/Мар.яна|Пробна/);
  assert.equal((await request('Покажи номер',{body:{hotel:'opal',voice_read:{...direct,room:901}}})).scope,'clarify');
  const before=rangeCalls.length;
  for(const invalid of [null,false,[],{},'bookings',{...direct,mode:'edit'},{...direct,mode:'other'},
    {...direct,start:end},{...direct,end:'2027-04-01'},{...direct,start:'2026-02-30'},
    {...direct,room:null},{...direct,room:'23'},{...direct,room:0},{...direct,room:2.5},
    {...direct,count:1},{...direct,mode:'availability',count:0},{...direct,mode:'availability',count:21},
    {...direct,mode:'availability',guest:'Проба'},{...direct,guest:['Проба']},{...direct,guest:'   '},
    {...direct,guest:'*'},{...direct,guest:null},{...direct,guest:'Проба, №22'},
    {...direct,hotel:'opal'},{...direct,action:'cancel'}]){
    await request('Створи бронювання',{body:{voice_read:invalid},status:400});
  }
  for (const opts of [{path:'/api/ops/ai'},{bearer:false},{widgets:false}]) {
    await request('Бронювання',{...opts,body:{voice_read:direct},status:403});
  }
  role='viewer';await request('Бронювання',{body:{voice_read:direct},status:403});role='editor';
  user=false;await request('Бронювання',{body:{voice_read:direct},status:401});user=true;
  quota=false;await request('Бронювання',{body:{voice_read:direct},status:429});quota=true;
  assert.equal((await read({},'Покажи бронювання та погоду')).scope,'outside');
  assert.equal(asked.length,0);
  assert.equal(rangeCalls.length,before);
  const free=await request('Які номери вільні?');
  assert.deepEqual(free.widget.items.map(x=>x.room),[21,901]);
  assert.deepEqual(free.widget.items[1],{kind:'free',room:901,label:'Будиночок 1',layout:'Два ліжка',capacity:3,
    checkIn:start,checkOut:end,guests:[],external:false});
  count=3;
  assert.deepEqual((await request('Місце для трьох?')).widget.items.map(x=>x.room),[901]);
  count=null;
  assert.equal((await request('Чи вільний будиночок №1?')).widget.total,1);
  assert.equal((await request('Чи вільний №99?')).widget.total,0);
  mode='bookings';
  const booked=(await request('Хто проживає на обрані дати?')).widget;
  assert.deepEqual(booked.items.map(x=>x.room),[22,23,25]);
  assert.deepEqual(booked.items[1].guests,['Фіктивний Іван']);
  assert.equal(booked.items[1].id,id);assert.equal(booked.items[1].version,4);
  const external=booked.items[2];
  assert.deepEqual(external.guests,[]);assert.equal(external.external,true);
  for(const key of ['id','version','sharing'])assert.ok(!(key in external));
  assert.deepEqual((await request('Хто живе в №23?')).widget.items.map(x=>x.room),[23]);
  assert.equal((await request('Хто живе в номері 99?')).widget.total,0);
  assert.equal((await request('Бронювання №23')).widget.total,1);
  for(const options of [{path:'/api/ops/ai'},{bearer:false},{widgets:false},{widgets:'true'}]){
    const reply=await request('Зайняті номери 13 грудня',options);
    assert.ok(!('widget' in reply));
    assert.doesNotMatch(JSON.stringify(reply),/Проба|Фіктивний|88888888/);
  }
  const desk={bearer:false,widgets:'desk',headers:{'sec-fetch-site':'same-origin'}};
  assert.deepEqual((await request('Зайняті номери 13 грудня',desk)).widget,booked);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,false]);
  await request('Бронювання',{...desk,body:{voice_read:direct},status:403});
  for(const overrides of [{headers:{}},{headers:{'sec-fetch-site':'cross-site'}},{path:'/api/ops/ai'},{bearer:true}]) {
    const reply=await request('Зайняті номери 13 грудня',{...desk,...overrides});
    assert.ok(!('widget' in reply));
  }
  role='viewer';await request('Бронювання',{...desk,status:403});role='editor';
  user=false;await request('Бронювання',{...desk,status:401});user=true;
  assert.doesNotMatch(JSON.stringify(asked),/Проба|Фіктивний|SECRET_NOTE|WebContact|88888888/);
  mode='movements';
  assert.deepEqual((await request('Заїзди і виїзди')).widget.items.map(x=>x.kind+':'+x.room),['departure:21','arrival:23','arrival:25']);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,true]);
  mode='arrivals'; assert.equal((await request('Заїзди')).widget.total,2);
  mode='departures'; assert.equal((await request('Виїзди')).widget.total,1);
  mode='bookings'; filter='Проба';
  assert.deepEqual((await request('Покажи бронювання Проба')).widget.items.map(x=>x.room),[22]);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,false]);
  assert.equal(calendarAnswer({hotel,mode,calendar,range:{start,end},text:'WebContact',
    guestFilter:'WebContact',count:1,withWidget:true}).widget.total,0);
  filter='Неіснуючий';
  assert.equal((await request('Бронювання Неіснуючий')).widget.total,0);
  assert.equal((await request('Бронювання за прізвищем Інший')).widget.total,0);
  filter=null;
  assert.equal((await request('Бронювання Невідомий на сьогодні')).widget.total,0);
  assert.equal((await request('Бронювання Проба на сьогодні')).widget.total,1);
  const long=calendarAnswer({hotel:'opal',mode,range:{start,end},calendar:{
    rooms:[{...room(1,2),hotel:'opal'}],entries:Array.from({length:93},()=>stay(1,start,end,'Fixture')),
  },count:1,text:'',withWidget:true}).widget;
  assert.equal(long.hotel,'opal');assert.equal(long.total,93);assert.equal(long.items.length,80);
  const outside=await request('Бронювання на сьогодні і погода');
  assert.equal(outside.scope,'outside');assert.ok(!outside.widget);
  role='viewer';await request('Бронювання на сьогодні',{status:403});
  user=false;await request('Бронювання на сьогодні',{status:401});
  user=true;role="editor";
  const {askChat}=load('app/admin/desk/chat-request.ts');
  const ask=(prompt,options={})=>askChat({hotel,day:start,prompt,journal:false,photo:'',group:false,
    signal:new AbortController().signal,...options});
  const search=await ask('Покажи список усіх бронювань на '+start);
  assert.deepEqual(search.widget,booked);
  assert.equal(deskCalls.length,1);
  assert.equal(deskCalls[0].url,mobile);
  assert.equal(deskCalls[0].payload.widgets,'desk');
  assert.equal(deskCalls[0].payload.month,'2026-12');
  assert.equal(search.proposal,undefined);
  await assert.rejects(ask('а'.repeat(1501)));
  await assert.rejects(ask('б'.repeat(6001),{group:true}));
  await assert.rejects(ask('в'.repeat(1201),{journal:true}));
  assert.equal(deskCalls.length,1);
  const proposal={action:'cancel',id,version:4};
  mockClientReply={message:'Чернетка',proposal};
  await assert.rejects(ask('Скасувати бронювання'));
  mockClientReply.review={checkIn:start,checkOut:end,roomName:'№22',guests:['Тест']};
  assert.deepEqual((await ask('Скасувати бронювання')).proposal.change,proposal);
  mockClientReply={message:'План',lines:[{change:proposal}],issues:[]};
  assert.equal((await ask('',{photo:'fixture'})).plan.lines.length,1);
  assert.equal(deskCalls.at(-1).url,mobile.replace('/ai','/plan'));
  mockClientReply={message:'Зведення'};
  assert.equal((await ask('Замовлення за місяць',{journal:true})).message,'Зведення');
  assert.deepEqual(deskCalls.at(-1),{url:'/api/reservations/ai',payload:{prompt:'Замовлення за місяць',section:'orders'}});
  assert.equal(deskCalls.length,5);
  console.log('Verified staff desk lookup, input limits, isolated journal reports and draft-only chat requests.');
  console.log('Verified mobile widget privacy, date boundaries, active stays, vacancies, movements, room and guest filters, scope and limits.');
})().catch(error=>{console.error(error);process.exitCode=1});
