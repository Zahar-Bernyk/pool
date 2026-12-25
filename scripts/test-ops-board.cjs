// Offline regression tests. Add --serve for an interactive local demo or
// --html /tmp/calendar.html for self-contained desktop and mobile checks.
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

function stays(){
  const types={},stay={};
  new Function('exports',compile('../../lib/ops/types.ts'))(types);
  new Function('exports','require',compile('stay.ts'))(stay,id=>{
    assert.equal(id,'@/lib/ops/types');
    return types;
  });
  const {selectNights,stayNights,nightSpans,timelineRuns,stayDates,nightLabel,guestsFrom,missingMonths,checkStay}=stay;
  const dates={check_in:'2026-12-31',check_out:'2027-01-02'};
  assert.deepEqual(selectNights('2026-12-31','2027-01-01'),dates);
  assert.deepEqual(selectNights('2027-01-01','2026-12-31'),dates);
  assert.equal(selectNights('2028-02-29','2028-02-29').check_out,'2028-03-01');
  assert.equal(stayNights('2026-03-28','2026-03-30'),2);
  assert.equal(stayNights('2026-12-31','2026-12-31'),0);
  assert.equal(stayNights('2026-02-29','2026-03-02'),0);
  assert.equal(stayNights(undefined,'2027-01-01'),0);
  assert.deepEqual([1,2,5,11,21].map(nightLabel),['1 ніч','2 ночі','5 ночей','11 ночей','21 ніч']);
  assert.deepEqual(guestsFrom('  Ірина Тестова\r\n\n Галина Тестова   '),['Ірина Тестова','Галина Тестова']);
  assert.deepEqual(missingMonths(dates,'2026-12'),['2027-01']);
  assert.deepEqual(missingMonths(dates,'2026-12,2027-01'),[]);
  assert.deepEqual(missingMonths({...dates,check_out:'2027-01-01'},'2026-12'),[],'Checkout does not occupy a night');

  const change={...dates,action:'book',room:23,sharing:'private'};
  const rooms=[23,24,31].map(number=>({number,capacity:number===31?1:2}));
  const guest='Ірина Тестова';
  const stayRow={...dates,room:23,id:'first',guests:[guest],kind:'booking',sharing:'private'};
  const one=[stayRow],closedNight=[{...stayRow,kind:'closed'}];
  assert.deepEqual(nightSpans([one,one,one,[],closedNight,closedNight]),
    ['start','middle','end',undefined,'start','end'],'Clip stays to displayed nights');
  for(const boundary of [closedNight,[{...stayRow,id:'next'}],[{...stayRow,origin:'web'}],
      [{...stayRow,room:24}],[stayRow,{...stayRow,id:'overlap'}]]) {
    assert.deepEqual(nightSpans([one,boundary,one]),['single','single','single'],'Never merge on guest name');
  }
  const two=['2026-12-30','2026-12-31'];
  const across=[{...stayRow,check_in:'2026-12-24'}];
  assert.deepEqual(timelineRuns(two,[across,across]),[
    {span:'start',length:2,before:true,after:false},{span:'end',length:0,before:false,after:true},
  ],'Expose both clipped edges without duplicating the guest');
  const leaving=[{...stayRow,check_in:two[0],check_out:two[1]}];
  const arriving=[{...stayRow,id:'other',check_in:two[1],check_out:'2027-01-01'}];
  assert.deepEqual(timelineRuns(two,[leaving,arriving]).map(run=>[run.length,run.before,run.after]),
    [[1,false,false],[1,false,false]],'Same-day departures and arrivals are separate');
  assert.equal(stayDates('2026-12-31','2027-01-03'),'31.12.26 → 03.01.27');
  const preview=(entries,patch={},guests=['Галина Тестова'],complete=true)=>
    checkStay({rooms,entries},{...change,...patch},guests,complete);
  assert.equal(preview([{...stayRow,check_out:dates.check_in},{...stayRow,check_in:dates.check_out}]).reason,'');
  assert.ok(preview([stayRow]).reason);
  assert.equal(preview([stayRow],{action:'edit',id:stayRow.id},[guest]).reason,'');
  assert.ok(preview([{...stayRow,origin:'web'}],{action:'edit',id:stayRow.id}).reason);
  assert.ok(preview([{...stayRow,room:24}],{},[guest.toLocaleUpperCase('uk')]).names);
  assert.ok(preview([],{},[guest,guest]).names);
  assert.ok(preview([],{room:31},[guest,'Галина Тестова']).reason);
  const closed={...stayRow,kind:'closed',guests:[]};
  assert.equal(preview([closed]).closed,true);
  assert.deepEqual(preview([closed],{},['Галина Тестова','Леся Тестова']).others.map(r=>r.number),[24]);
  assert.deepEqual(preview([closed,{...stayRow,room:24}]).others.map(r=>r.number),[31]);
  assert.deepEqual(preview([closed],{},[guest],false).others,[],'Never suggest unchecked dates');
  const sharing={sharing:'women'},first={...stayRow,...sharing,check_out:'2027-01-01'};
  const second={...stayRow,...sharing,id:'second',check_in:'2027-01-01'};
  assert.ok(preview([first],{sharing:'men'}).reason);
  assert.equal(preview([first,second],sharing).reason,'','Count shared beds per night');
  assert.ok(preview([first,{...second,check_in:dates.check_in}],sharing).reason);
  console.log('Calendar stay, selection, conflicts, sharing and alternatives passed');
}

async function checkDialogs(){
  const wait=()=>new Promise(r=>setTimeout(r,40));
  const find=q=>document.querySelector(q);
  const check=(v,m)=>{if(!v)throw Error(m)};
  const until=async(test,message)=>{
    for(let i=0;i<80;i++){if(test())return;await wait()}
    throw Error(message);
  };
  const click=async q=>{const btn=find(q);check(btn&&!btn.disabled,'No active '+q);btn.click();await wait()};
  const fill=async(q,value)=>{
    const input=find(q);
    check(input&&!input.disabled,'No input '+q);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));await wait();
  };
  const guest='Тестовий Гість',session={displayName:'Тест Редактор',role:'editor'};
  const entry={room:23,version:1,id:crypto.randomUUID(),guests:[guest],sharing:'private',kind:'booking',
    note:'',check_in:'2026-12-14',check_out:'2026-12-21'};
  const data={session,rooms:[23,24,43].map(number=>({number,capacity:2,description:'Окреме ліжко'})),entries:[entry],aiEnabled:true};
  const saves=[];
  const app=ReactDOM.createRoot(find('#root'));
  const mount=async props=>{
    ReactDOM.flushSync(()=>app.render(React.createElement(modules['./ops-board'].OpsBoard,{
      canEdit:true,displayName:session.displayName,initialDay:'2026-12-16',...props
    })));
    await until(()=>find('input[type=search]'),'Calendar failed to load');
  };
  let role='viewer',status=401,reads=0;
  window.fetch=async(url,options)=>{
    if(url==='/api/ops/access')return Response.json({...session,role});
    if(options.method==='GET'){reads++;return Response.json(data)}
    saves.push(JSON.parse(options.body));
    return Response.json(status===409?{error:'stale',code:'OPS_STALE'}:{result:true},{status});
  };
  await mount({key:'pin'});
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
  await click(change+' [aria-label="Закрити"]');

  // Pick the third room, not the first available one. The same board is
  // mounted inside the staff workspace and on the standalone PIN calendar.
  const cell=day=>'.day[data-room="43"][data-day="2026-12-'+day+'"]';
  const freeRoom=()=>find(cell(16))?.getClientRects().length?cell(16):'.roomList li:nth-child(3) .roomCard';
  const close=change+' [aria-label="Закрити"]';
  const verifyRange=(start,end)=>{
    const modal=find(change);
    const dates=[...modal.querySelectorAll('input[type=date]')].map(i=>i.value);
    check(modal.open&&modal.querySelector('textarea'),'Expected a booking draft');
    check(modal.querySelector('select')?.value==='43','Selected room changed');
    check(dates.join('/')===start+'/'+end,'Wrong stay '+dates.join('/')+' expected '+start+'/'+end);
    check(modal.scrollWidth<=modal.clientWidth+1,'Booking dialog overflows horizontally');
    check(modal.querySelector('.staySummary strong')?.textContent.includes('43'),'Missing selected room in confirmation');
  };
  status=200;
  saves.length=0;
  check(find(freeRoom())?.getClientRects().length,'Missing visible free room');
  await click(freeRoom());
  verifyRange('2026-12-16','2026-12-17');
  const newGuest='Марія Тестова';
  await fill(change+' textarea',newGuest);
  await click(change+' .nightStep [aria-label="Додати ніч"]');
  verifyRange('2026-12-16','2026-12-18');
  await click(change+' .nightStep [aria-label="Забрати ніч"]');
  verifyRange('2026-12-16','2026-12-17');
  check(saves.length===0,'Draft actions must not submit a booking');
  await click(change+' button.primary');
  await until(()=>!find(change)?.open,'Booking dialog did not close after save');
  check(saves.length===1&&saves[0].hotel==='manor','Expected one save in chosen hotel');
  const saved=saves[0].change;
  check(saved.room===43&&saved.action==='book'&&saved.guests.join()===newGuest,'Saved wrong room or guest');
  check(saved.check_in==='2026-12-16'&&saved.check_out==='2026-12-17','Saved wrong dates');

  const desk={workspace:true,journalMode:true,initialHotel:'manor'};
  await mount({...desk,key:'desk'});
  const night=day=>find('.day[data-room="23"][data-day="2026-12-'+day+'"]');
  check(night(14).dataset.span==='start'&&night(16).dataset.span==='middle'&&night(19).dataset.span==='end','Stay should be clipped to the visible week');
  check(!find(cell(16)).dataset.span,'Empty nights should not be joined');
  check(night(19).dataset.after==='true','A stay extending past the last visible night needs an edge');
  const label=night(14).parentElement.querySelector('.stayCaption');
  check(label?.textContent.includes(guest)&&!night(16).parentElement.querySelector('.stayCaption'),'One readable label per stay');
  const initialReads=reads;
  await click(freeRoom());
  verifyRange('2026-12-16','2026-12-17');
  await fill(change+' textarea',newGuest);
  await click(change+' .presets [aria-label="3 ночі"]');
  verifyRange('2026-12-16','2026-12-19');
  await mount({...desk,key:'desk',active:false});
  await until(()=>!find(change).open,'Hidden calendar must hide its modal');
  await mount({...desk,key:'desk',active:true});
  await until(()=>find(change).open,'Returning should recover the draft');
  verifyRange('2026-12-16','2026-12-19');
  check(reads===initialReads&&find(change+' textarea').value===newGuest,'Quick return must keep the draft without a duplicate read');
  await click(close);
  if(freeRoom()===cell(16)){
    const initial=find(cell(16));
    initial.focus();
    initial.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
    check(document.activeElement===find(cell(17))&&!find(change)?.open,'Arrow keys move focus without booking');
    await click('button[aria-label="Вибрати 17.12.2026"]');
    check(find('input[aria-label="Обрана дата"]').value==='2026-12-17','Header date selection failed');
    await click('button[aria-label="Вибрати 16.12.2026"]');
    const drag=async(start,end,cancel=false)=>{
      const from=find(cell(start)),to=find(cell(end));
      function pointer(target,type,relatedTarget=null){
        const rect=target.getBoundingClientRect();
        target.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,
          clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,
          pointerId:1,pointerType:'mouse',isPrimary:true,button:0,buttons:type==='pointerup'?0:1,relatedTarget}));
      }
      pointer(from,'pointerdown');
      await until(()=>from.dataset.range,'First night is not highlighted');
      pointer(from,'pointerout',to);
      pointer(to,'pointerover',from);
      pointer(to,'pointermove');
      await until(()=>to.dataset.range,'Last night is not highlighted');
      if(cancel){
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
        pointer(to,'pointerup');
        await wait();
        check(!find(change)?.open&&!find('[data-range]'),'Cancelled selection should not open a draft');
        return;
      }
      pointer(to,'pointerup');
      await until(()=>find(change)?.open,'Dragging did not open a booking draft');
      verifyRange('2026-12-16','2026-12-19');
      await click(close);
    };
    await drag(16,18,true);
    await drag(16,18);
    await drag(18,16);
  }
  await mount({...desk,key:'desk',active:false});
  const backgroundReads=reads;
  window.dispatchEvent(new Event('pm:refresh'));
  await wait();
  check(reads===backgroundReads,'Do not fetch a hidden tab');
  await mount({...desk,key:'desk',active:true});
  await until(()=>reads===backgroundReads+1,'Hidden calendar did not update once on return');
  await mount({key:'app',journalMode:true,embedded:true});
  const board=find('#ops-calendar');
  check(board.dataset.inlineRefresh==='true','Embedded board did not opt into native refresh');
  await click(freeRoom());
  await fill(change+' textarea',newGuest);
  const appReads=reads;
  window.dispatchEvent(new Event('pm:refresh'));
  await until(()=>reads===appReads+1,'Embedded board did not refresh');
  await wait();
  verifyRange('2026-12-16','2026-12-17');
  check(find('#ops-calendar')===board&&reads===appReads+1&&find(change+' textarea').value===newGuest,
    'Refresh must preserve the booking draft without replacing the page');
  await click(close);
  await mount({...desk,key:'link',initialRoom:43,initialNew:true,initialDay:'2026-12-31',initialCheckout:'2027-01-02'});
  check(!board.dataset.inlineRefresh,'Removed board left the native refresh marker behind');
  await until(()=>find(change)?.open,'Missing booking draft from a room link');
  verifyRange('2026-12-31','2027-01-02');
  await click(close);
  session.role='viewer';
  await mount({...desk,key:'viewer',canEdit:false});
  await click(freeRoom());
  check(!find(change+' form')&&!find(change+' .primary'),'Viewer must not get an editable draft');
  check(saves.length===1,'Opening or dismissing a draft must not save');
  app.unmount();
}

function browser(output){
    const read=file=>fs.readFileSync(file,'utf8');
    const dist=path.join(__dirname,'../node_modules');
    const scripts=['react/umd/react.production.min.js','react-dom/umd/react-dom.production.min.js'].map(p=>read(path.join(dist,p)));
    scripts.push(`const modules={react:React,'./ops.module.css':{default:new Proxy({},{get:(_,prop)=>prop})},'@/lib/ops/batch':{isBatchPrompt:()=>false},
        '@/app/admin/desk/ChatStarterDeck':{ChatStarterDeck:()=>null}};
      const require=id=>{if(!modules[id])throw Error('Missing fixture module '+id);return modules[id]};`);
    for(const [name,file] of [['@/lib/ops/types','../../lib/ops/types.ts'],['./ops-requests','ops-requests.ts'],
      ['./ops-batch','ops-batch.tsx'],['./stay','stay.ts'],['./ops-mobile-calendar','ops-mobile-calendar.tsx'],
      ['./StayFields','StayFields.tsx'],['./ops-board','ops-board.tsx']]){
      scripts.push(`(function(exports){${compile(file)}})(modules['${name}']={});`);
    }
    scripts.push(`if(location.pathname==='/check'||${Boolean(output)}){
        function finish(result){
          document.body.textContent=result;
          if(parent!==window)parent.postMessage({result},'*');
        }
        (${checkDialogs})().then(()=>finish('Calendar checks passed'),e=>finish('Failed '+e.message+'\\n'+e.stack));
      }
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
          if(change.action==='book'){
            entries.push({...change,kind:'booking',version:1,id:crypto.randomUUID()});
            return Response.json({result:true});
          }
          if(index<0)return Response.json({error:'Немає такого бронювання.'},{status:400});
          if(change.action==='cancel')entries.splice(index,1);
          else entries[index]={...entries[index],...change,version:change.version+1};
          return Response.json({result:true});
        };
        ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(modules['./ops-board'].OpsBoard,{
          canEdit:true,displayName:session.displayName,initialDay:'2026-12-16'
        }));
      }`);
    const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'";
    if(output)scripts.unshift(`addEventListener('error',e=>parent.postMessage({result:'Failed '+e.message},'*'));`);
    const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'">'+
      '<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:16px system-ui;--paper:#fff;--surface:#fff;--soft:#eee;--ink:#111;--muted:#555;--line:#ddd}'+
      read(path.join(root,'ops.module.css'))+'</style><body><div id="root"></div><script>'+scripts.join('\n;\n')+'</script>';
    if(output){
      // Only one frame may own focus. Focusing a second frame legitimately
      // cancels a pending drag in the first via the window blur handler.
      const source=JSON.stringify(html).replaceAll('<','\\u003c');
      fs.writeFileSync(output,`<!doctype html><meta charset="utf-8"><title>Calendar checks</title>
        <style>body{font:16px system-ui}iframe{border:none;display:block;height:840px}pre{white-space:pre-wrap}</style>
        <h1>Calendar checks</h1>
        <script>
          const page=${source};
          const queue=[['mobile',390],['tablet',768],['air',820],['desktop',1280],['wide',1366]];
          function next(){
            if(!queue.length)return;
            const [id,width]=queue.shift();
            const report=document.createElement('pre'),frame=document.createElement('iframe');
            report.id=id;
            report.textContent=width+'px running';
            frame.width=width;
            function finish(result){
              clearTimeout(timeout);
              removeEventListener('message',receive);
              report.textContent=width+'px '+result;
              frame.remove();
              setTimeout(next,0);
            }
            function receive(event){
              if(event.source===frame.contentWindow&&event.data?.result)finish(event.data.result);
            }
            const timeout=setTimeout(()=>finish('Failed: frame timed out'),60000);
            addEventListener('message',receive);
            frame.srcdoc=page;
            document.body.append(report,frame);
          }
          next();
        </script>`);
      console.log('Open '+path.resolve(output)+' in a browser');
      return;
    }
    require('node:http').createServer((req,res)=>{
      if(!['/','/check'].includes(req.url)){res.writeHead(404);res.end();return}
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store',
        'content-security-policy':policy});
      res.end(html);
    }).listen(31874,'127.0.0.1',()=>console.log('Local demo http://127.0.0.1:31874/   Checks http://127.0.0.1:31874/check'));
}
requests().then(()=>{
  stays();
  const i=process.argv.indexOf('--html');
  if(i!==-1)browser(process.argv[i+1]||'calendar-check.html');
  else if(process.argv.includes('--serve'))browser();
}).catch(e=>{console.error(e);process.exitCode=1});
