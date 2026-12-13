const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

// The real Supabase query builder runs against in-memory event fixtures.
const rows = [];
let staff = null, calls = 0, collision = false, failure = false;
const db = createClient('https://fixture.invalid', 'fixture', {
  auth: {persistSession:false,autoRefreshToken:false},
  global: {fetch:async (url, opts) => {
    calls++;
    const {pathname, searchParams:p} = new URL(url);
    assert.equal(pathname, '/rest/v1/event_bookings');
    if (failure) return Response.json({message:'fixture'}, {status:400});
    if (opts.method === 'POST') {
      const row = JSON.parse(opts.body);
      if (collision || rows.some(r => r.id === row.id)) {
        collision = false;
        return Response.json({code:'23505'}, {status:409});
      }
      rows.push(row);
      return new Response(null,{status:201});
    }
    if (!p.has('venue')) return Response.json(rows.filter(r => p.get('id') === 'eq.' + r.id));
    assert.equal(p.get('status'),'in.(tentative,confirmed)');
    const start = /^\(event_date\.gte\.([\d-]+),end_date\.gte\.\1\)$/.exec(p.get('or'))[1];
    const end = /^lte\.([\d-]+)$/.exec(p.get('event_date'))[1];
    return Response.json(rows.filter(r => p.get('id') !== 'neq.' + r.id && p.get('venue') === 'eq.' + r.venue &&
      ['confirmed','tentative'].includes(r.status) && r.event_date <= end && (r.end_date || r.event_date) >= start));
  }},
});
const sent = [];
const mocks = {
  '@/lib/ops/notifications':{notifyStaffActivity:async(...args)=>sent.push(args)},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/reservations/auth':{journalStaff:async()=>staff},
  '@/lib/ops/server':{opsInput:req=>req.json(),opsJson:(body,status=200)=>Response.json(body,{status})},
};
function load(module) {
  if (Object.hasOwn(mocks,module)) return mocks[module];
  if (!module.startsWith('@/')) return require(module);
  const exports = {};
  const js = ts.transpileModule(readFileSync(resolve(__dirname,'..',module.slice(2)+'.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require',js)(exports,load);
  return exports;
}
const {POST} = load('@/app/api/reservations/events/route');
const base = {requestId:randomUUID(),event_type:'banquet',venue:'Зала 1',event_date:'2026-12-15',
  end_date:'2026-12-17',status:'confirmed',guests_count:'48',price_total:'15000',created_by:'ignored'};
async function send(extra,status) {
  const res = await POST(new Request('https://fixture.invalid/',{method:'POST',body:JSON.stringify({...base,...extra})}));
  const data = await res.json();
  assert.equal(res.status,status,JSON.stringify(data));
  return data;
}
(async()=>{
  await send({},401);
  staff = {role:'admin'};
  await send({},403);
  staff = {role:'superadmin',email:'test@example.test',fullName:'Tester'};
  for (const patch of [{event_date:'2026-02-30'},{end_date:'2026-12-14'},{venue:'Зала 4'},
    {event_type:'constructor'},{status:'unknown'},{price_total:-1},{guests_count:[23]},{email:'broken'}]) {
    await send(patch,400);
  }
  assert.equal(calls,0);
  assert.equal((await send({},200)).id,base.requestId);
  assert.equal(rows[0].guests_count,48);
  assert.equal(rows[0].price_total,15000);
  assert.equal(rows[0].created_by,staff.email);
  await send({},200);
  await send({price_total:'10000'},409);
  assert.equal(rows.length,1);
  const booking = {requestId:randomUUID(),event_type:'wedding',event_date:'2026-12-17',end_date:null};
  const {review} = await send(booking,409);
  assert.ok(review);
  assert.equal(rows.length,1);
  await send({...booking,event_date:'2026-12-16',review},409);
  await send({...booking,review},200);
  await send({...booking,review},200);
  assert.equal(rows.length,2);
  collision = true;
  await send({...booking,requestId:randomUUID(),venue:'Палац'},200);
  await send({...booking,requestId:randomUUID(),event_date:'2026-12-18'},200);
  await send({...booking,requestId:randomUUID(),event_date:'2026-12-14',end_date:'2026-12-15'},409);
  rows[0].status='cancelled';
  await send({...booking,requestId:randomUUID(),event_date:'2026-12-16'},200);
  failure=true;
  await send({...booking,requestId:randomUUID()},503);
  assert.equal(rows.length,5);
  assert.deepEqual(sent,rows.map(row=>['Нову подію підтверджено','events','event:'+row.id+':create',{day:row.event_date}]));
  console.log('PASS journal events: staff access, validation, retry, conflict warning, override, dates and venues');
})().catch(e=>{console.error(e);process.exitCode=1;});
