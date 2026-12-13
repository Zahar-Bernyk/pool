const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {dirname,resolve} = require('node:path');
const ts = require('typescript');
const {createClient} = require('@supabase/supabase-js');

// Exercise the actual app route and Supabase query encoder. The transport
// never leaves this process and no database credentials are read.
let role='superadmin', query, table, prefer, calls=0;
const db=createClient('https://fixture.invalid','synthetic',{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async (input,opts)=>{
    assert.equal(opts.method,'GET');
    calls++;
    const url=new URL(input);
    table=url.pathname.split('/').at(-1);
    query=url.searchParams;
    prefer=new Headers(opts.headers).get('prefer');
    return Response.json([{id:'fixture'}],{headers:{'Content-Range':'0-0/519'}});
  }}
});
const mocks={
  '@/lib/ops/notifications':{notifyStaffActivity:async()=>assert.fail('Unexpected push')},
  '@/lib/ops/server':{opsJson:(data,status=200)=>Response.json(data,{status})},
  '@/lib/reservations/auth':{journalStaff:async()=>role?{role}:null},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
};
const cache=new Map();
function load(file){
  if(cache.has(file))return cache.get(file);
  const exports={};
  const localRequire=name=>{
    if(Object.hasOwn(mocks,name))return mocks[name];
    if(name.startsWith('@/'))return load(resolve(__dirname,'..',name.slice(2)+'.ts'));
    if(name.startsWith('.'))return load(resolve(dirname(file),name+'.ts'));
    throw Error('Unexpected dependency '+name);
  };
  const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require',js)(exports,localRequire);
  cache.set(file,exports);
  return exports;
}
const {GET}=load(resolve(__dirname,'../app/api/reservations/route.ts'));
async function get(params='',status=200){
  const before=calls;
  const res=await GET(new Request('https://fixture.invalid/api/reservations?'+params));
  assert.equal(res.status,status,params);
  assert.equal(calls-before,status===200?1:0,params);
  return res.json();
}
(async()=>{
  role=null;
  await get('period=archive',401);
  role='admin';
  await get('period=current',403);
  role='superadmin';
  for(const invalid of ['period=all','period=archive,or(status.eq.active)','filter=unknown','venue=hall4','filter=pool&venue=hall3','month=2026-13','hotel=unlisted','page=-1'])await get(invalid,400);

  const {rows,total,today}=await get();
  assert.match(today,/^20\d\d-\d\d-\d\d$/);
  assert.equal(table,'reservation_journal');
  assert.equal(total,519);
  assert.equal(rows.length,1);
  assert.match(prefer,/count=exact/);
  assert.equal(query.get('order'),'start_date.asc,source.asc,id.asc');
  assert.equal(query.get('limit'),'35');
  assert.equal(query.get('offset'),'0');
  assert.equal(query.has('source'),false);
  const active=[
    '(status.is.null,status.not.in.(completed,cancelled,used))',
    '(end_date.gte.'+today+',and(end_date.is.null,start_date.gte.'+today+'))'
  ];
  assert.deepEqual(query.getAll('or'),active);
  await get('period=current&filter=hotel&hotel=opal');
  assert.deepEqual(query.getAll('or'),active);
  assert.equal(query.get('source'),'in.(internal,online)');
  assert.equal(query.get('hotel'),'eq.opal');
  assert.equal(query.get('start_date'),'lte.'+today);
  await get('period=upcoming&filter=order&q=Гість&page=2');
  assert.deepEqual(query.getAll('or'),active);
  assert.equal(query.get('start_date'),'gt.'+today);
  assert.equal(query.get('offset'),'70');
  assert.equal(query.get('source'),'eq.order');
  assert.equal(query.get('search_text'),'ilike.%Гість%');
  await get('period=archive&filter=wedding&venue=hall1&month=2026-12');
  assert.equal(query.get('order'),'start_date.desc,source.asc,id.asc');
  assert.equal(query.get('source'),'eq.event');
  assert.equal(query.get('start_date'),'lt.2027-01-01');
  assert.deepEqual(query.getAll('or'),[
    '(status.in.(completed,cancelled,used),end_date.lt.'+today+',and(end_date.is.null,start_date.lt.'+today+'))',
    '(end_date.gte.2026-12-01,and(end_date.is.null,start_date.gte.2026-12-01))',
    '(title.eq.Весілля,title.like.Весілля · *)'
  ]);
  assert.equal(query.get('title'),'ilike.% · Зала 1');
  for(const [venue,label] of Object.entries({hall2:'Зала 2',hall3:'Зала 3',palace:'Палац'})){
    await get('filter=banquet&venue='+venue);
    assert.equal(query.get('source'),'eq.event');
    assert.equal(query.getAll('or').at(-1),'(title.eq.Банкет,title.like.Банкет · *)');
    assert.equal(query.get('title'),'ilike.% · '+label);
  }
  await get('venue=other');
  assert.equal(query.get('source'),'eq.event');
  assert.deepEqual(query.getAll('title'),['Зала 1','Зала 2','Зала 3','Палац'].map(label=>'not.ilike.% · '+label));
  await get('section=orders');
  assert.equal(query.get('source'),'eq.order');
  for(const section of ['clients','payments','comments']){
    await get('section='+section);
    assert.equal(query.has('or'),false);
    assert.equal(table,section==='clients'?'reservation_contacts':'reservation_timeline');
  }
  console.log('Journal schedule passed: roles, active/departure dates, archive, ordering, exact counts, paging, month overlap, hotels, venue and category filters, secondary sections.');
})().catch(e=>{console.error(e);process.exitCode=1});
