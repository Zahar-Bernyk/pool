const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

const today = '2026-12-13', tomorrow = '2026-12-14', yesterday = '2026-12-12';
const now = Date.parse('2026-12-13T07:00:00Z');
class Clock extends Date { static now() { return now; } }
const at = minutes => new Date(now - minutes * 60000).toISOString();
const room = (number,capacity,hotel='manor') => ({number,capacity,hotel});
const stay = (id,room,extra={}) => ({id,room,hotel:'manor',status:'active',kind:'booking',sharing:'private',
  guests:['PRIVATE-NAME'],check_in:today,check_out:tomorrow,...extra});
const web = (id,room,extra={}) => stay(id,room,{paid:true,manual:false,guests:2,extra_bed:false,created_at:at(60),...extra});
const event = (id,venue,extra={}) => ({id,venue,event_date:today,end_date:null,status:'confirmed',...extra});
const order = (id,status='confirmed',service_date=today) => ({id,status,service_date});
const data = {
  ops_rooms:[room(21,2),room(22,2),room(23,3),room(24,2),room(31,2),room(32,4),room(33,2),
    room(901,3),room(902,2),room(903,4),room(1,1,'opal'),room(2,2,'opal')],
  ops_entries:[
    stay('share-b',21,{sharing:'women'}),stay('share-a',21,{sharing:'women'}),
    stay('leave',22,{check_in:yesterday,check_out:today}),stay('enter',22),
    stay('closure',23,{kind:'closed',guests:[]}),stay('cancelled',23,{status:'cancelled'}),
    stay('expired',24,{check_in:'2026-12-10',check_out:yesterday}),
    stay('opal',1,{hotel:'opal',check_in:yesterday}),stay('no-overlap',1,{hotel:'opal',check_in:tomorrow,check_out:'2026-12-15'}),
    stay('cottage',901,{guests:['PRIVATE-NAME','PRIVATE-NAME','PRIVATE-NAME']}),
  ],
  room_bookings:[
    web('manual',24,{paid:false,manual:true,guests:3,extra_bed:true}),
    web('paid',31),web('expired-hold',32,{paid:false,created_at:at(16)}),
    web('temporary',33,{paid:false,created_at:at(14)}),web('hold-with-conflict',23,{paid:false,created_at:at(14)}),
    web('cancelled',31,{status:'cancelled'}),web('inactive',31,{status:'inactive'}),
  ],
  event_bookings:[event('ending','Зала 1',{event_date:yesterday,end_date:today}),event('other','Палац'),
    event('cancelled','Зала 1',{status:'cancelled'}),event('completed','Зала 1',{status:'completed'}),
    event('draft',null,{status:'tentative'}),event('old',null,{event_date:yesterday}),
    event('too-late',null,{event_date:'2026-12-21'})],
  reservation_orders:[order('ok'),order('later','confirmed',tomorrow),order('draft','tentative'),order('gone','cancelled')],
};
let fail, truncate;
const queries = [];
// Use the actual Supabase query builder with no network. No real credentials or personal data.
const db = createClient('https://shift-fixtures.invalid','synthetic',{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async (url,init)=>{
    const {pathname,searchParams:q} = new URL(url);
    const table = pathname.split('/').pop();
    queries.push(table);
    assert.ok(Object.hasOwn(data,table), 'Unexpected table '+table);
    assert.equal(init.method,table==='reservation_orders'?'HEAD':'GET');
    assert.match(new Headers(init.headers).get('prefer'),/count=exact/);
    const fields=q.get('select').split(',');
    assert.ok(!fields.some(c=>['*','name','phone','email','note','client_name','price_total','total_minor'].includes(c)));
    if (table===fail) return Response.json({message:'PRIVATE-ERROR'},{status:400});
    let rows=data[table];
    for (const [col,condition] of q) {
      if(col==='select') continue;
      if(col==='or' && table==='room_bookings') {
        assert.equal(condition,'(paid.eq.true,manual.eq.true,created_at.gte.'+at(15)+')');
        rows=rows.filter(r=>r.paid||r.manual||r.created_at>=at(15));
      } else if(col==='or' && table==='event_bookings') {
        const day=q.get('or').split('gte.')[1].split(',')[0];
        assert.equal(condition,'(event_date.gte.'+day+',end_date.gte.'+day+')');
        rows=rows.filter(r=>r.event_date>=day||r.end_date>=day);
      } else if(condition==='in.(tentative,confirmed)') rows=rows.filter(r=>['tentative','confirmed'].includes(r[col]));
      else if(condition.startsWith('eq.')) rows=rows.filter(r=>r[col]===condition.slice(3));
      else if(condition.startsWith('gte.')) rows=rows.filter(r=>r[col]>=condition.slice(4));
      else if(condition.startsWith('lte.')) rows=rows.filter(r=>r[col]<=condition.slice(4));
      else assert.fail('Unexpected filter '+condition);
    }
    const total=rows.length;
    if(table===truncate) rows=rows.slice(0,-1);
    const body=init.method==='HEAD'?null:JSON.stringify(rows.map(r=>Object.fromEntries(fields.map(f=>[f,r[f]]))));
    const headers=table===truncate && init.method==='HEAD'?{}:{'Content-Range':'0-0/'+total};
    return new Response(body,{status:200,headers});
  }},
});
const mocks={
  'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>db},
};
function load(file) {
  const local = name=>{
    if(Object.hasOwn(mocks,name))return mocks[name];
    if(name.startsWith('@/'))return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if(name.startsWith('.'))return load(resolve(dirname(file),name+'.ts'));
    return require(name);
  };
  const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  new Function('exports','require','Date',js)(exports,local,Clock);
  return exports;
}
const {checkShift}=load(resolve(__dirname,'../lib/ops/shift-check.ts'));
(async()=>{
  await assert.rejects(checkShift('2026-02-29',false));
  assert.equal(queries.length,0);
  const report=await checkShift(today,false);
  assert.ok(!queries.includes('reservation_orders'));
  assert.deepEqual(report,{day:today,through:'2026-12-20',hotels:[
    {hotel:'manor',total:10,free:3,arrivals:6,departures:1},
    {hotel:'opal',total:2,free:1,arrivals:0,departures:0}],events:2,findings:[]});
  assert.deepEqual(await checkShift(today,true),{...report,orders:1});

  const mapped=await checkShift(today,false,true);
  assert.deepEqual(mapped.hotels[0].rooms.map(r=>r.state),['booking','booking','closed','booking','booking','free','hold','booking','free','free']);
  for(const h of mapped.hotels)assert.equal(h.rooms.filter(r=>r.state==='free').length,h.free);
  assert.doesNotMatch(JSON.stringify(mapped),/PRIVATE|share-a|share-b|manual|orders/);

  data.ops_entries.push(stay('over',901,{sharing:'men'}),stay('closed',23),
    stay('web-clash',24),stay('a',902,{sharing:'men',check_out:'2026-12-18'}),
    stay('b',902,{sharing:'women',check_in:tomorrow,check_out:'2026-12-17'}),
    stay('too-many',2,{hotel:'opal',guests:['PRIVATE-1','PRIVATE-2','PRIVATE-3'],check_in:'2026-12-20',check_out:'2026-12-21'}),
    stay('outside-period',2,{hotel:'opal',check_in:'2026-12-21',check_out:'2026-12-24'}));
  data.event_bookings.push(event('same-day','Зала 1',{status:'tentative'}),event('unknown',null,{event_date:'2026-12-20'}),
    event('legacy','Банкетна зала',{event_date:tomorrow}), event('custom-a','PRIVATE-LOCATION',{event_date:tomorrow}),
    event('custom-b','PRIVATE-LOCATION',{event_date:tomorrow}));
  const result=await checkShift(today,true);
  const {findings:f}=result;
  assert.equal(f.length,9);
  assert.ok(f.every(e=>/^[a-f0-9]{64}$/.test(e.id)));
  assert.equal(new Set(f.map(e=>e.id)).size,9);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|web-clash|too-many|same-day|custom-a/);
  assert.ok(f.slice(0,5).every(e=>e.priority==='urgent' && e.destination==='ops_calendar'));
  assert.ok(f.slice(5).every(e=>e.priority==='review' && e.destination==='events'));
  assert.ok(f.some(e=>e.title.includes('Будиночок 1') && e.detail.includes('4 з 3')));
  assert.ok(f.some(e=>e.title.includes('Будиночок 2') && e.day===tomorrow && e.detail.includes('умови підселення')));
  assert.ok(f.some(e=>e.title.includes('№23') && e.detail.includes('закриттям')));
  assert.ok(f.some(e=>e.title.includes('№24') && e.detail.includes('сайту')));
  assert.ok(f.some(e=>e.hotel==='opal' && e.day==='2026-12-20'));
  assert.ok(f.some(e=>e.title.includes('Зала 1') && e.detail.includes('попередніх')));
  assert.equal(f.filter(e=>e.title.includes('Уточніть')).length,2);
  for (const table of Object.values(data)) table.reverse();
  assert.deepEqual(await checkShift(today,true),result);
  const later=await checkShift('2026-12-15',false);
  assert.ok(later.findings.some(e=>e.id===f.find(x=>x.title.includes('Будиночок 2')).id));
  assert.equal(later.events,0);
  for (const key of Object.keys(data)) {
    fail=key;
    await assert.rejects(checkShift(today,true),/Incomplete/);
    fail=null;
    truncate=key;
    await assert.rejects(checkShift(today,true),/Incomplete/);
    truncate=null;
  }
  const original=data.ops_rooms;
  data.ops_rooms=original.filter(r=>r.number!==901);
  await assert.rejects(checkShift(today,false),/Invalid stay/);
  data.ops_rooms=original;
  assert.deepEqual(await checkShift(today,true),result);
  console.log('Shift checks passed: two hotels, cottages, turnover, shared rooms, closed nights, holds, website, venues, orders, stable IDs, no PII and incomplete data.');
})().catch(e=>{console.error(e);process.exitCode=1;});
