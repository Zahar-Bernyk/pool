// Isolated client tests. No live requests, account sessions or payment records.
const fs=require('node:fs'), assert=require('node:assert/strict');
const ts=require('typescript'), react=require('react'), {renderToStaticMarkup}=require('react-dom/server');
const desk='app/admin/desk/';
const read=file=>fs.readFileSync(file,'utf8');
function load(file,modules={},globals={}) {
  const js=ts.transpileModule(read(file),{fileName:file,compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText;
  const exports={};
  Function('exports','require',...Object.keys(globals),js)(exports,id=>{
    assert.ok(Object.hasOwn(modules,id),id);return modules[id];
  },...Object.values(globals));
  return exports;
}
const types=load('lib/ops/types.ts');
const helpers=load(desk+'payment-summary.ts',{'@/lib/ops/types':types});
const {parseSummary,summarize}=helpers;
const entry=(date,amount,count=1)=>({date,amount,count});
const result={ok:true,today:'2027-01-02',
  hotel:[entry('2026-12-26',1),entry('2026-12-27',2),entry('2027-01-02',3,2),entry('2027-02-01',4)],
  pool:[entry('2027-01-01',5),entry('2027-01-02',6),entry('2027-01-03',7),entry('2028-01-01',8)]};
const data=parseSummary(result);
for(const [period,hotel,pool,buckets] of [
  ['day',3,6,1],['week',5,11,3],['month',3,18,3],['year',7,18,2],['all',10,26,3],
]){
  const {total,rows}=summarize(data,period);
  assert.equal(total.hotel.amount,hotel);
  assert.equal(total.pool.amount,pool);
  assert.equal(rows.length,buckets);
}
assert.equal(summarize(data,'day').total.hotel.count,2);
assert.equal(summarize(data,'year').rows[0].date,'2027-02');
assert.equal(summarize(parseSummary({...result,pool:[],hotel:[]}),'all').rows.length,0);
for(const invalid of [{ok:true},{...result,ok:false},{...result,pool:null},{...result,hotel:[entry('2027-02-29',90)]},
  {...result,pool:[entry('2027-01-02',NaN)]}])assert.throws(()=>parseSummary(invalid));
const css=read(desk+'payment-report.module.css');
require('postcss').parse(css);
const modules={'@/lib/ops/types':types,'./payment-summary':helpers,'./Icon':{Icon:()=>null},
  'react/jsx-runtime':require('react/jsx-runtime'),'./payment-report.module.css':{default:new Proxy({},{get:(_,k)=>k})}};
const file=desk+'PaymentReport.tsx';
const markup=renderToStaticMarkup(react.createElement(load(file,{...modules,react}).default));
assert.match(markup,/type="password"/);
assert.doesNotMatch(markup,/₴|Оплачено разом/);
const dashboard=read('app/admin/AdminDashboard.tsx');
const overview=dashboard.slice(dashboard.indexOf("{tab === 'dashboard'"),dashboard.indexOf("{tab === 'bookings'"));
assert.match(overview,/Останні бронювання/);
assert.doesNotMatch(overview,/₴|\.amount|Дохід/);
assert.doesNotMatch(dashboard,/revToday/);

const states=[],listeners={};
let index=0,cleanup,answer,requests=0;
const hooks={
  useState(initial){const key=index++;if(!(key in states))states[key]=initial;return [states[key],v=>states[key]=v];},
  useRef(initial){const key=index++;return states[key]??={current:initial};},
  useMemo(fn){return fn();},useCallback(fn){return fn;},useEffect(fn){cleanup??=fn();},
};
const browser={hidden:false,addEventListener:(name,fn)=>{listeners[name]=fn;},removeEventListener:name=>delete listeners[name]};
const globals={document:browser,window:browser,fetch:async (url,opts)=>{
  assert.equal(url,'/api/reports/unlock');assert.equal(opts.method,'POST');
  assert.equal(opts.cache,'no-store');assert.equal(JSON.parse(opts.body).summary,true);
  requests++;
  return {ok:true,json:()=>answer};
}};
const Report=load(file,{...modules,react:hooks},globals).default;
const render=()=>{index=0;return Report().props.children;};
const submit=()=>{
  render().props.children.find(el=>el?.type==='input').props.onChange({target:{value:'offline'}});
  render().props.onSubmit({preventDefault(){}});
};
const advance=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  assert.equal(render().type,'form');assert.equal(requests,0);
  let resolve;
  answer=new Promise(res=>resolve=res);
  submit();await advance();
  browser.hidden=true;listeners.visibilitychange();browser.hidden=false;
  resolve(result);await advance();
  assert.equal(render().type,'form');
  answer=result;submit();await advance();
  const view=render();
  assert.deepEqual(view.props.data,data);
  const html=renderToStaticMarkup(view);
  assert.match(html,/Оплачено разом/);assert.match(html,/Готель/);assert.match(html,/Басейн/);
  listeners.pagehide();
  assert.equal(render().type,'form');assert.equal(requests,2);
  cleanup();
  console.log('Payment report privacy, navigation lock, monthly, yearly and seven-day totals passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
