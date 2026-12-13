const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

// Run the real handlers and PostgREST query builder. No real network, mail, push or credentials.
const id = randomUUID(), day = '2026-12-13';
const params = { params: { id } };
const sent = [];
let staff = null, failWrite = false, failPush = false, rejected = false;
const row = { id, manual:true, paid:false, status:'active', spots:[1], room:21,
  check_in:day, check_out:'2026-12-15', date:day, name:'PRIVATE', amount:90210 };
const tables = {bookings:{...row},room_bookings:{...row}};
const db = createClient('https://fixture.invalid', 'fixture', {
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async(url,opts)=>{
    const {pathname,searchParams:q} = new URL(url);
    const table = pathname.split('/').at(-1);
    const previous = tables[table];
    const matches = previous && ['id','status','version','code'].every(k=>!q.has(k)||q.get(k)==='eq.'+previous[k]);
    if (opts.method === 'GET') return Response.json(matches?[previous]:[]);
    if (failWrite) return Response.json({message:'fixture'},{status:400});
    const patch = opts.body ? JSON.parse(opts.body) : {};
    let result;
    if (opts.method === 'POST') {
      if (table === 'reservation_orders' && previous?.id === patch.id) {
        assert.match(new Headers(opts.headers).get('prefer'),/ignore-duplicates/);
        return Response.json([]);
      }
      result = tables[table] = {id,version:1,...patch};
      if (table === 'event_bookings') return Response.json(result);
    } else if (matches) {
      if (opts.method === 'DELETE') {
        result = previous;
        delete tables[table];
      } else {
        result = tables[table] = {...previous,...patch};
      }
    }
    if (!q.has('select')) return new Response(null,{status:204});
    return Response.json(result?[result]:[]);
  }},
});
const create = async body=>{
  assert.equal(body.manual,true);
  return rejected?{ok:false,error:'INVALID'}:{ok:true,booking:row};
};
const mocks = {
  'next/server':{NextResponse:Response},
  '@/lib/ops/notifications':{notifyStaffActivity:async(...args)=>{
    sent.push(args);
    if (failPush) throw Error('simulated delivery failure');
  }},
  '@/lib/ops/server':{opsInput:req=>req.json(),opsJson:(body,status=200)=>Response.json(body,{status})},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/supabase/server':{createClient:()=>db},
  '@/lib/supabase/auth':{getAdminEmail:async()=>staff?.email},
  '@/lib/reservations/auth':{journalStaff:async()=>staff},
  '@/lib/reservations/schedule':{},
  '@/lib/events/auth':{getStaff:async()=>staff},
  '@/lib/booking-service':{createBooking:create},
  '@/lib/room-booking-service':{createRoomBooking:create},
  '@/lib/email':{sendGuestEmail:async()=>assert.fail('unexpected email')},
  '@/lib/spots':{TOTAL_SPOTS:52},
  '@/lib/rooms':{ALL_ROOMS:[21],ROOM_TO_CATEGORY:{}},
  '@/lib/dates':{},
};
function load(name) {
  if (Object.hasOwn(mocks,name)) return mocks[name];
  if (!name.startsWith('@/')) return require(name);
  const exports = {};
  const source = readFileSync(resolve(__dirname,'..',name.slice(2)+'.ts'),'utf8');
  const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require',js)(exports,load);
  return exports;
}
const route = path=>load('@/app/api/'+path+'/route');
const {editKey} = load('@/app/api/reservations/activity-key');
const orders = route('reservations').POST;
const events = route('events/bookings').POST;
const event = route('events/bookings/[id]');
async function check(handler,body,expected,status=200) {
  const response = await handler({json:async()=>({...body})},params);
  assert.equal(response.status,status,JSON.stringify(await response.json()));
  assert.deepEqual(sent.splice(0),expected?[expected]:[]);
}
(async()=>{
  const order = {action:'order',requestId:id,title:'PRIVATE',client_id:randomUUID(),amount:'90210',date:day,status:'confirmed'};
  await check(orders,order,null,401);
  staff = {role:'superadmin',email:'private@example.test'};
  const key = 'order:'+id+':';
  await check(orders,order,['Нове замовлення','journal',key+'1',{day}]);
  await check(orders,order); // replay of upsert
  await check(orders,{...order,id,version:1},['Замовлення оновлено','journal',key+'2',{day}]);
  await check(orders,{...order,id,version:1},null,409);
  await check(orders,{...order,id,version:2,status:'cancelled'},['Замовлення скасовано','journal',key+'3',{day}]);
  await check(orders,{...order,id,version:3,status:'cancelled'});
  await check(orders,{...order,requestId:randomUUID(),status:'tentative'});

  const booking = {event_type:'banquet',event_date:day,client_name:'PRIVATE',price_total:90210};
  const eventKey = 'event:'+id+':';
  await check(events,booking);
  await check(event.PATCH,{notes:'PRIVATE'});
  await check(event.PATCH,{status:'cancelled'});
  await check(events,{...booking,status:'confirmed'},['Нову подію підтверджено','events',eventKey+'create',{day}]);
  await check(event.PATCH,{venue:'Зала 2'},['Подію оновлено','events',editKey('event',id,{venue:'Зала 2'}),{day}]);
  await check(event.PATCH,{status:'cancelled'},['Подію скасовано','events',editKey('event',id,{status:'cancelled'}),{day}]);
  await check(event.PATCH,{status:'cancelled'});
  await check(event.DELETE,{});
  await check(events,{...booking,status:'confirmed'},['Нову подію підтверджено','events',eventKey+'create',{day}]);
  await check(event.DELETE,{},['Подію скасовано','events',eventKey+'delete',{day}]);
  await check(event.DELETE,{});

  for (const [path,table,kind,dest,subject] of [
    ['bookings','bookings','pool','pool','басейну'],
    ['rooms/bookings','room_bookings','room','ops_calendar','номера']
  ]) {
    const add = route(path).POST, edit = route(path+'/[id]/edit').POST;
    const details = kind==='room'?{hotel:'manor',day}:{day};
    const suffix = [dest,editKey(kind,id,{name:'PRIVATE'}),details];
    assert.doesNotMatch(suffix[1],/PRIVATE/);
    assert.notEqual(suffix[1],editKey(kind,id,{name:'another'}));
    rejected = true;
    await check(add,{},null,400);
    rejected = false;
    await check(add,{},['Нове бронювання '+subject,dest,kind+':'+id+':create',details]);
    await check(edit,{});
    failWrite = true;
    await check(edit,{name:'PRIVATE'},null,500);
    failWrite = false;
    failPush = true;
    await check(edit,{name:'PRIVATE'},['Оновлено бронювання '+subject,...suffix]);
    failPush = false;
    tables[table].manual = false;
    await check(edit,{name:'PRIVATE'}); // unpaid online hold
    tables[table].paid = true;
    await check(edit,{name:'PRIVATE'},['Оновлено бронювання '+subject,...suffix]);
  }
  const cancel = route('bookings/[id]/cancel').POST;
  await check(cancel,{},['Бронювання басейну скасовано','pool','pool:'+id+':cancel',{day}]);
  await check(cancel,{});
  console.log('PASS activity alerts: confirmed orders, events, rooms and pool, privacy, retries and failures');
})().catch(error=>{console.error(error);process.exitCode=1;});
