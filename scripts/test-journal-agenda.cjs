const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const ts = require('typescript');

function load(name) {
  const file=resolve(__dirname,'../lib/reservations',name+'.ts');
  const {outputText}=ts.transpileModule(readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  });
  const exports={};
  new Function('exports','require',outputText)(exports,dep=>{
    assert.equal(dep,'./types');
    return load('types');
  });
  return exports;
}
const {makeAgenda,readToday}=load('agenda');
const {journalPageSize:size}=load('types');
const today='2026-12-14', before='2026-12-13', after='2026-12-15';

// The schedule endpoint already excludes cancelled, finished and out-of-period rows.
const stay=(id,overrides={})=>({id:String(id),source:'internal',hotel:'manor',
  title:'Номер 21',client_name:null,start_date:before,end_date:after,status:'active',...overrides});
const service=source=>({id:source,source,hotel:null,title:source,client_name:null,
  start_date:today,end_date:null,status:'confirmed'});
const page=(rows,total=rows.length,day=today)=>({rows,total,today:day});

(async()=>{
  const items=[
    service('pool'),stay('resident'),service('order'),
    stay('opal',{hotel:'opal',title:'Номер 1',start_date:today}),
    stay('later',{title:'Номер 10',start_date:today}),
    stay('same',{source:'online',end_date:today}),
    stay('same',{title:'Номер 2',start_date:today,client_name:'Я'}),
    service('event'),stay('first',{title:'Номер 2',start_date:today,client_name:'А'}),
    stay('leaving',{end_date:today,title:'Номер 22'})
  ];
  const snapshot=await readToday(async n=>{assert.equal(n,0);return page(items);});
  assert.deepEqual(snapshot,page(items));
  const groups=makeAgenda(snapshot.rows,today);
  assert.deepEqual(groups.map(g=>[g.key,g.items.map(row=>row.id)]),[
    ['departure',['same','leaving']],['arrival',['first','same','later','opal']],
    ['event',['event']],['order',['order']],['stay',['resident']],['pool',['pool']]
  ]);
  assert.deepEqual(makeAgenda([],today),[]);
  assert.deepEqual(await readToday(async()=>page([])),page([]));

  // A busy day can fill two pages before the first arrival.
  const residents=Array.from({length:2*size},(_,i)=>stay(i));
  const arrival=stay('arrival',{source:'online',start_date:today});
  for(const rows of [residents,[...residents,arrival]]) {
    const calls=[];
    const result=await readToday(async n=>{
      calls.push(n);
      return page(rows.slice(n*size,(n+1)*size),rows.length);
    });
    assert.deepEqual(calls,rows===residents?[0,1]:[0,1,2]);
    assert.deepEqual(result,page(rows));
    assert.deepEqual(makeAgenda(result.rows,today).map(g=>[g.key,g.items.length]),
      rows===residents?[['stay',2*size]]:[['arrival',1],['stay',2*size]]);
  }

  // Never combine stale pages when a row moves, the count changes or Kyiv rolls over.
  const first=page(residents.slice(0,size),size+1);
  for(const last of [
    page([arrival],size+2),page([arrival],size+1,after),
    page([residents[0]],size+1),page([],size+1)
  ]) {
    const calls=[];
    const fresh=page([arrival],1,after);
    const result=await readToday(async n=>{
      calls.push(n);
      return calls.length===1?first:calls.length===2?last:fresh;
    });
    assert.deepEqual(calls,[0,1,0]);
    assert.deepEqual(result,fresh);
    const attempts=[];
    await assert.rejects(readToday(async n=>{attempts.push(n);return n===0?first:last;}),/Оновіть журнал/);
    assert.deepEqual(attempts,[0,1,0,1]);
  }
  await assert.rejects(readToday(async()=>page([arrival,arrival])),/Оновіть журнал/);
  await assert.rejects(readToday(async()=>page([arrival],2)),/Оновіть журнал/);
  await assert.rejects(readToday(async()=>{throw Error('aborted');}),/aborted/);
  console.log('Journal agenda passed: day sections, numeric room order, full pagination, source identity, rollover, retry and partial results.');
})().catch(e=>{console.error(e);process.exitCode=1;});
