// Offline regression tests. Add --serve to open a local browser fixture with
// the real React dialogs, no backend and only synthetic bookings.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'../app/ops-forclients');
const compile=file=>ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React
}}).outputText;

async function requests(){
  const exports={},calls=[];
  let responder;
  new Function('exports','fetch',compile('ops-requests.ts'))(exports,(url,init)=>{
    calls.push({url,...init});
    return responder(init);
  });
  const {boardRequest,BoardError,nextHistory,readMonths,sameSession}=exports;
  const actor={displayName:'Тест Редактор',role:'editor'};
  const api='/api/ops',body={requestId:'same'};
  assert.ok(sameSession(actor,{...actor}));
  assert.ok(!sameSession(actor,{...actor,role:'viewer'}));
  assert.ok(!sameSession(actor,{...actor,displayName:'Інший Редактор'}));
  assert.ok(!sameSession(actor,undefined));
  responder=()=>new Response('expired',{status:401});
  await assert.rejects(boardRequest(api,{actor,body,saving:true}),e=>e instanceof BoardError&&e.expired);
  assert.equal(calls.length,1);
  const request=calls[0];
  assert.equal(request.headers.get('X-Ops-Editor'),encodeURIComponent(actor.displayName));
  assert.equal(request.headers.get('X-Ops-Role'),actor.role);
  assert.equal(request.credentials,'same-origin');
  assert.equal(request.cache,'no-store');
  assert.equal(request.body,JSON.stringify(body));
  responder=()=>Response.json({code:'OPS_STALE',error:'stale'},{status:409});
  await assert.rejects(boardRequest(api,{actor,body,saving:true}),e=>e.code==='OPS_STALE'&&!e.expired);
  responder=({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('timeout'))));
  await assert.rejects(boardRequest(api,{timeout:10,actor,body,saving:true}),e=>e.code==='UNKNOWN_SAVE');
  assert.equal(calls.length,3,'never auto-replay a save');
  assert.ok(calls[2].signal.aborted);
  const result={rooms:[],entries:[{id:'same'}],session:actor};
  responder=()=>Response.json(result);
  const calendar=await readMonths(api,'manor','2026-12,2027-01',actor);
  assert.equal(calendar.entries.length,1);
  responder=()=>Response.json({...result,session:{...actor,role:'viewer'}});
  await assert.rejects(readMonths(api,'manor','2026-12',actor),e=>e.expired);
  assert.deepEqual(nextHistory(['1','2','3','4'],'5'),['2','3','4','5']);
  assert.deepEqual(nextHistory(['x'.repeat(3000)],'до 21.12'),['до 21.12']);
  assert.deepEqual(nextHistory(['1'],'x'.repeat(3001)),[]);
  console.log('Calendar request tests passed');
}

async function checkDialogs(){
  const wait=()=>new Promise(r=>setTimeout(r,60));
  const find=q=>document.querySelector(q);
  const check=(v,m)=>{if(!v)throw Error(m)};
  const click=async q=>{const btn=find(q);check(btn&&!btn.disabled,'No active '+q);btn.click();await wait()};
  const fill=async(q,value)=>{
    const input=find(q);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));await wait();
  };
  const guest='Тестовий Гість',session={displayName:'Тест Редактор',role:'editor'};
  const entry={room:23,version:1,id:crypto.randomUUID(),guests:[guest],sharing:'private',kind:'booking',
    note:'',check_in:'2026-12-14',check_out:'2026-12-21'};
  const data={session,rooms:[23,43].map(number=>({number,capacity:2,description:'Окреме ліжко'})),entries:[entry],aiEnabled:true};
  const saves=[];
  let role='viewer',status=401;
  window.fetch=async(url,options)=>{
    if(url==='/api/ops/access')return Response.json({...session,role});
    if(options.method==='GET')return Response.json(data);
    saves.push(JSON.parse(options.body));
    return Response.json(status===409?{error:'stale',code:'OPS_STALE'}:{result:true},{status});
  };
  ReactDOM.createRoot(find('#root')).render(React.createElement(modules['./ops-board'].OpsBoard,{
    canEdit:true,displayName:session.displayName,initialDay:'2026-12-16'
  }));
  await wait();await wait();
  const change='dialog[aria-labelledby="ops-dialog-title"]',resume='.resumeDialog';
  await fill('input[type=search]','тестовий');
  await click('.matches button');
  check(find(change).open&&find('.before').textContent.includes(guest),'Search opens the right edit');
  await fill(change+' textarea','Змінений Гість');
  await click(change+' button.primary');
  check(find(resume)?.open&&getComputedStyle(find(change)).visibility==='hidden','Expired edit protected');
  await fill('input[name=pin]','0000');await click(resume+' button.primary');
  check(find(resume)?.open&&saves.length===1,'Viewer must not resume an editor draft');
  role='editor';status=200;
  await fill('input[name=pin]','0000');await click(resume+' button.primary');
  check(!find(resume)&&saves.length===1&&find(change+' textarea').value==='Змінений Гість','Explicit review required');
  await click(change+' button.primary');
  check(!find(change).open&&saves.length===2&&JSON.stringify(saves[0])===JSON.stringify(saves[1]),'Draft and original request ID preserved');
  await click(innerWidth<=900?'.roomCard':'button[aria-label^="№23, 16.12"]');
  await click(change+' .entry button.ghost');
  check(find('.before').textContent.includes(guest),'Cancellation shows booking');
  status=409;
  await click(change+' button.primary');
  check(!find(change+' button.primary')&&saves.length===3,'Stale cancellation cannot overwrite');
  await click(change+' button.secondary');
  check(find(change+' .entry')&&saves.length===3,'Reload only, no replay');
}

function browser(){
    const read=file=>fs.readFileSync(file,'utf8');
    const dist=path.join(__dirname,'../node_modules');
    const scripts=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(p=>read(path.join(dist,p)));
    scripts.push(`const modules={react:React,'./ops.module.css':{default:new Proxy({},{get:(_,prop)=>prop})},'@/lib/ops/batch':{isBatchPrompt:()=>false}};
      const require=id=>modules[id];`);
    for(const [name,file] of [['@/lib/ops/types','../../lib/ops/types.ts'],['./ops-requests','ops-requests.ts'],
      ['./ops-batch','ops-batch.tsx'],['./ops-mobile-calendar','ops-mobile-calendar.tsx'],['./ops-board','ops-board.tsx']]){
      scripts.push(`(function(exports){${compile(file)}})(modules['${name}']={});`);
    }
    scripts.push(`if(location.pathname==='/check')(${checkDialogs})().then(()=>document.body.textContent='Calendar checks passed',e=>document.body.textContent='Failed '+e.stack);
      else {
        const session={displayName:'Тест Редактор',role:'editor'};
        const entries=[{id:crypto.randomUUID(),version:1,room:23,sharing:'private',kind:'booking',note:'',
          guests:['Тестовий Гість'],check_in:'2026-12-14',check_out:'2026-12-21'}];
        const rooms=[21,22,23,24,31,32,33,34,41,42,43,44].map(number=>({number,capacity:2,description:'Два окремі ліжка'}));
        let expired=true;
        window.fetch=async(url,options)=>{
          if(url==='/api/ops/access'){expired=false;return Response.json(session)}
          if(options.method==='GET')return Response.json({session,rooms,entries});
          if(expired)return Response.json({error:'Expired'},{status:401});
          const {change}=JSON.parse(options.body);
          const index=entries.findIndex(e=>e.id===change.id);
          if(index<0)return Response.json({error:'Цей приклад підтримує редагування або скасування №23.'},{status:400});
          if(change.action==='cancel')entries.splice(index,1);
          else entries[index]={...entries[index],...change,version:change.version+1};
          return Response.json({result:true});
        };
        ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(modules['./ops-board'].OpsBoard,{
          canEdit:true,displayName:session.displayName,initialDay:'2026-12-16'
        }));
      }`);
    const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}'+
      read(path.join(root,'ops.module.css'))+'</style><body><div id="root"></div><script>'+scripts.join('\n;\n')+'</script>';
    require('node:http').createServer((req,res)=>{
      if(!['/','/check'].includes(req.url)){res.writeHead(404);res.end();return}
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store',
        'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'"});
      res.end(html);
    }).listen(31874,'127.0.0.1',()=>console.log('Local demo http://127.0.0.1:31874/   Checks http://127.0.0.1:31874/check'));
}
requests().then(()=>{if(process.argv.includes('--serve'))browser()}).catch(e=>{console.error(e);process.exitCode=1});
