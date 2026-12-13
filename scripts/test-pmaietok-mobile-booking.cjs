/* No network or credentials. Exercise the route against a read-only Supabase stub. */
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, mocks = {}) {
  const source = readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const code = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022
  }}).outputText;
  const exports = {};
  new Function('exports', 'require', 'process', 'fetch', code)(exports, key => {
    assert.ok(mocks[key], key);
    return mocks[key];
  }, {env:{NEXT_PUBLIC_SUPABASE_URL:'https://db.invalid',NEXT_PUBLIC_SUPABASE_ANON_KEY:'anon'}},
    () => assert.fail('Unexpected network access'));
  return exports;
}
const token = 'Bearer staff-fixture';
const id = '01234567-89ab-cdef-0123-456789abcdef';
const day = '2026-12-13';
const pool = {kind:'pool',action:'edit',reference:id};
const create = {...pool,action:'create',reference:'PM-ABCDEF'};
const room = {...pool,kind:'room'};
const active = {id,status:'active',paid:true,manual:false,created_at:new Date().toISOString()};
const pushes = [];
const calls = [];
let host = true, staff = true, quota = true, row = active;
const route = load('app/api/reservations/mobile-booking/route.ts', {
  '@/lib/ops/types':load('lib/ops/types.ts'),
  '@/lib/ops/server':{
    opsInput:(req, limit) => { assert.equal(limit,1024); return req.json(); },
    opsJson:(body,status=200) => Response.json(body,{status}),
  },
  '@/lib/events/auth':{getStaff:async(req,required) => {
    assert.equal(required,true);
    return req.headers.get('authorization')===token && staff ? {email:'test@example.invalid'} : null;
  }},
  '@/lib/reservations/auth':{journalHostAllowed:()=>host, journalActor:s=>s},
  '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async(name,params)=>{
    assert.equal(name,'ops_take_ai_slot');
    assert.equal(params.p_actor,'mobile-activity:test@example.invalid');
    return {data:quota};
  }})},
  '@supabase/supabase-js':{createClient:(url,key,opts)=>{
    assert.equal(key,'anon');
    assert.equal(opts.global.headers.Authorization,token);
    return {from:table=>({select:fields=>({eq:(field,value)=>({maybeSingle:async()=>{
      const asRoom=table==='room_bookings';
      const dateField=asRoom?'check_in':'date';
      assert.equal(fields,'id,status,paid,manual,created_at,'+dateField);
      calls.push([table,field,value]);
      return {data:row && {...row,[dateField]:day}};
    }})})})};
  }},
  '@/lib/ops/notifications':{notifyStaffActivity:async(...args)=>pushes.push(args)},
});
async function check(input,status,authorization=token) {
  const before=pushes.length;
  const req=new Request('https://staff.invalid/api/reservations/mobile-booking',{
    method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(input)
  });
  const response=await route.POST(req);
  assert.equal(response.status,status);
  assert.deepEqual(await response.json(),{ok:status===200});
  assert.equal(pushes.length,before+(status===200?1:0));
}
(async()=>{
  host=false; await check(room,404); host=true;
  await check(room,401,'');
  staff=false; await check(room,401); staff=true;
  await check({...pool,title:'not allowed'},400);
  await check({...room,action:'create'},400);
  await check({...pool,kind:'unknown'},400);
  await check({...pool,reference:'bad'},400);
  await check({...pool,action:'delete'},400);
  quota=false; await check(pool,429); quota=true;
  assert.equal(calls.length,0);
  row=null; await check(room,404);
  row={...active,paid:false}; await check(room,404);
  row={...active,created_at:'2020-01-01T00:00:00Z'}; await check(create,404);
  row={...active,status:'cancelled'}; await check(pool,404);
  row=active; await check({...room,action:'cancel'},404);
  for(const [data,title] of [
    [create,'Нове бронювання басейну'],
    [pool,'Бронювання басейну оновлено'],
    [{...pool,action:'cancel'},'Бронювання басейну скасовано'],
    [room,'Бронювання номера оновлено'],
    [{...room,action:'cancel'},'Бронювання номера скасовано']
  ]) {
    const asRoom=data.kind==='room';
    row={...active,manual:asRoom,paid:!asRoom,status:data.action==='cancel'?'cancelled':'active'};
    await check(data,200);
    assert.deepEqual(calls.at(-1),[asRoom?'room_bookings':'bookings',data.action==='create'?'code':'id',data.reference]);
    const key='mobile:'+data.kind+':'+id+':'+data.action;
    const eventKey=pushes.at(-1)[2];
    if(data.action==='edit') assert.match(eventKey,new RegExp('^'+key+':'+day+':[0-9]+$'));
    else assert.equal(eventKey,key);
    assert.deepEqual(pushes.at(-1),[title,asRoom?'ops_calendar':'pool',eventKey,
      asRoom?{hotel:'manor',day}:{day}]);
  }
  console.log('Mobile booking notifications OK (5 events, invalid and invisible rows suppressed)');
})().catch(error=>{console.error(error);process.exitCode=1;});
