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
const mobile='/api/reservations/calendar/ai';
let role='editor', user=true, mode='availability', filter=null, count=null, asked=[], rangeCalls=[];
const mappings={
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async()=>({data:true})})},
  '@/lib/ops/server':{
    getCalendarUser:async r=>user ? {id:'actor',role,...(new URL(r.url).pathname===mobile?{restricted:role!=='editor'}:{})} : null,
    loadCalendarRange:async(...args)=>{rangeCalls.push(args);return calendar},
    opsInput:async r=>r.json(),
    opsJson:(body,status=200)=>Response.json(body,{status}),
  },
};
const mockFetch=async(url,request)=>{
  const payload=JSON.parse(request.body);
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
async function request(prompt, {path=mobile,bearer=true,widgets=true,status=200}={}){
  const res=await POST(new Request('https://example.test'+path,{
    method:'POST',headers:bearer?{authorization:'Bearer fixture'}:{},
    body:JSON.stringify({hotel,month:'2026-12',day:start,prompt,widgets}),
  }));
  assert.equal(res.status,status);
  const data=await res.json();
  assert.doesNotMatch(JSON.stringify(data),/SECRET_NOTE|WebContact|Hidden/);
  assert.doesNotMatch(data.message??'',/Проба|Фіктивний|Expired|Future|88888888/);
  return data;
}
(async()=>{
  for(const text of ['Бронювання на сьогодні','Покажи всі бронювання на сьогодні!','Які є бронювання сьогодні?']){
    assert.equal(bookingDay(text,start),start);
  }
  assert.equal(bookingDay('Броні на завтра',start),end);
  assert.equal(bookingDay('Бронювання на завтра','2026-12-31'),'2027-01-01');
  for(const text of ['Скасуй бронювання на сьогодні','Вільні номери на сьогодні','Погода та бронювання на сьогодні']){
    assert.equal(bookingDay(text,start),undefined);
  }
  const today=await request('Бронювання на сьогодні');
  assert.equal(today.widget.kind,'bookings');
  assert.equal(today.widget.start,todayKyiv());
  assert.equal(today.widget.end,addDays(todayKyiv(),1));
  assert.equal(asked.length,0);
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
  assert.doesNotMatch(JSON.stringify(asked),/Проба|Фіктивний|SECRET_NOTE|WebContact|88888888/);
  mode='movements';
  assert.deepEqual((await request('Заїзди і виїзди')).widget.items.map(x=>x.kind+':'+x.room),['departure:21','arrival:23','arrival:25']);
  assert.deepEqual(rangeCalls.at(-1),[hotel,start,end,true]);
  mode='arrivals'; assert.equal((await request('Заїзди')).widget.total,2);
  mode='departures'; assert.equal((await request('Виїзди')).widget.total,1);
  mode='bookings'; filter='Проба';
  assert.deepEqual((await request('Покажи бронювання Проба')).widget.items.map(x=>x.room),[22]);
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
  console.log('Verified mobile widget privacy, date boundaries, active stays, vacancies, movements, room and guest filters, scope and limits.');
})().catch(error=>{console.error(error);process.exitCode=1});
