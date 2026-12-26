// Offline fixtures only. Both authentication mechanisms, the lock and all DB I/O are mocked.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const today='2026-12-25';
let browser=0,mobile=0,reads=0,granted=true,allowed=true,verified=true,dbError=false,missing=false;
const data={
  room_bookings:Array.from({length:513},(_,index)=>({service_day:index===512?'2026-12-24':today,amount:10})),
  bookings:[{service_day:today,amount:60}],
};
function client(isMobile){
  return {
    auth:{getUser:async token=>{
      if(isMobile){mobile++;assert.equal(token,'fixture');}
      else {browser++;assert.equal(token,undefined);}
      return {data:{user:{email:'test@example.invalid'}}};
    }},
    from(table){
      reads++;
      let offset,limit;
      return {
        select(cols,opts){assert.equal(cols,table==='bookings'?'service_day:date,amount':'service_day:check_in,amount');
          assert.deepEqual(opts,{count:'exact'});return this;},
        eq(field,value){assert.equal(value,field==='status'?'active':true);return this;},
        order(field){assert.equal(field,'id');return this;},
        range(start,end){offset=start;limit=Math.min(start+200,end+1);return this;},
        async abortSignal(){
          return {data:missing?[]:data[table].slice(offset,limit),count:data[table].length,error:dbError?Error('internal fixture'):null};
        }
      };
    },
  };
}
const modules={
  'server-only':{},
  '@supabase/supabase-js':{createClient:(_url,_key,settings)=>{
    assert.equal(settings.global.headers.Authorization,'Bearer fixture');
    assert.equal(settings.auth.persistSession,false);return client(true);
  }},
  '@/lib/supabase/admin-access':{isAdminEmail:()=>granted},
  '@/lib/supabase/server':{createClient:()=>client(false)},
  '@/lib/ops/types':{todayKyiv:()=>today},
  '@/lib/ops/server':{opsInput:r=>r.input,opsJson:(body,status=200)=>({body,status})},
  '@/lib/rate-limit':{allow:()=>allowed},
  'node:crypto':{scrypt:()=>{},timingSafeEqual:()=>verified},
  'node:util':{promisify:()=>async()=>Buffer.alloc(0)}
};
function load(name){
  const code=ts.transpileModule(fs.readFileSync(name,'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const exports={};
  Function('require','exports','process','fetch',code)(key=>{assert.ok(Object.hasOwn(modules,key),key);return modules[key];},
    exports,{env:{}},()=>assert.fail('unexpected network'));
  return exports;
}
modules['@/lib/reports/summary']=load('lib/reports/summary.ts');
const {POST}=load('app/api/reports/unlock/route.ts');
const run=(token,summary=true)=>POST({headers:new Headers(token===undefined?{}:{authorization:token}),input:{password:'test',summary}});
(async()=>{
  assert.equal((await run('bad')).status,401);
  assert.equal(browser,0);
  granted=false;
  assert.equal((await run('Bearer fixture')).status,401);
  granted=true;allowed=false;
  assert.equal((await run()).status,429);
  allowed=true;verified=false;
  assert.equal((await run()).status,403);
  verified=true;
  assert.deepEqual((await run(undefined,false)).body,{ok:true});
  assert.equal(reads,0);
  const expected={ok:true,today,hotel:[{date:'2026-12-24',count:1,amount:10},{date:today,count:512,amount:5120}],
    pool:[{date:today,count:1,amount:60}]};
  assert.deepEqual((await run()).body,expected);
  assert.deepEqual((await run('Bearer fixture')).body,expected);
  assert.equal(mobile,2);assert.equal(browser,4);
  missing=true;
  assert.equal((await run()).status,503);
  missing=false;dbError=true;
  const failure=await run();
  assert.equal(failure.status,503);
  assert.doesNotMatch(JSON.stringify(failure),/internal|hotel|pool/);
  console.log('Report sessions, lock, short pages, privacy and incomplete results passed');
})().catch(err=>{console.error(err);process.exitCode=1;});
