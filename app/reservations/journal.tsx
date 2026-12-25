'use client';

import {useCallback,useEffect,useMemo,useState,useRef,Fragment,type FormEvent} from 'react';
import {dayTitles,makeAgenda,readToday,type DayGroup,type TodayPage} from '@/lib/reservations/agenda';
import {Dialog,DialogActivity} from './journal-dialog';
import {EventEditor} from './event-editor';
import {hotelNames,isHotel,todayKyiv,addDays,type Hotel} from '@/lib/ops/types';
import {methodLabel,money,sectionLabel,sourceLabel,sources,statuses,statusLabel,journalPageSize,type Activity,type ClientRow,type Order,type RecordRow,type Section,type Source} from '@/lib/reservations/types';
import css from './journal.module.css';

const dateWithYear=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/Kyiv'});
const weekdayDate=new Intl.DateTimeFormat('uk-UA',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Kyiv'});
const weekdayDateWithYear=new Intl.DateTimeFormat('uk-UA',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Kyiv'});
const plurals=new Intl.PluralRules('uk-UA');
const fmtDay=(day:string)=>dateWithYear.format(new Date(day.length===10?day+'T12:00:00Z':day));
const errorText=(e:unknown)=>e instanceof Error?e.message:'Не вдалося виконати дію.';
const eventLabel:Record<string,string>={comment:'Коментар',deposit:'Завдаток',refund:'Повернення',partial:'Часткова оплата',final:'Остаточна оплата',online_paid:'Онлайн-оплата'};
const promptExamples:Record<Section,string>={bookings:'Скільки активних бронювань цього місяця?',clients:'Як пов’язати бронювання з карткою клієнта?',orders:'Який статус обрати для нового замовлення?',payments:'Як зафіксувати завдаток або повернення?',comments:'Напиши робочий коментар про пізнє заселення.'};

async function request<T>(url:string,body?:object,signal?:AbortSignal):Promise<T> {
  const res=await fetch(url,{cache:'no-store',signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||'Не вдалося з’єднатися з журналом.');
  return data;
}
async function signOut() {
  await request('/api/reservations/session',{action:'logout'});
  window.location.reload();
}

export function JournalLogin({logoutOnly=false}:{logoutOnly?:boolean}) {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setBusy(true);setError('');
    const form=new FormData(e.currentTarget);
    try {await request('/api/reservations/session',{email:form.get('email'),password:form.get('password')});window.location.reload();}
    catch(e){setError(errorText(e));setBusy(false);}
  }
  if(logoutOnly)return <button className={css.ghost} onClick={()=>signOut().catch(e=>setError(errorText(e)))}>{error||'Вийти'}</button>;
  return <main className={css.center}><section className={css.login}>
    <span className={css.badge} aria-hidden="true"><svg width="30" height="30" viewBox="0 0 32 32" fill="none"><path d="M4 25V7h1.4L16 21 26.6 7H28v18" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
    <p className={css.eyebrow}>Підгорецький Маєток · Опал</p>
    <h1>Електронний журнал</h1><p>Робочий простір для команди. Увійдіть під своїм обліковим записом співробітника.</p>
    <form onSubmit={submit}><label>Робоча пошта або логін<input name='email' required autoComplete='username' autoCapitalize='none' maxLength={254}/></label>
      <label>Пароль<input name='password' type='password' required autoComplete='current-password'/></label>
      {error&&<p role='alert' className={css.error}>{error}</p>}
      <button className={css.primary} disabled={busy}>{busy?'Входимо…':'Увійти'}</button>
    </form>
  </section></main>;
}

type Row=RecordRow|ClientRow|Activity;
type Detail={record:RecordRow;activity:Activity[];order:Order|null};
type Target={source:Source;id:string};
type EditMode={type:'client';client?:ClientRow;link?:Target}|{type:'order';order?:Order}|{type:'comment'|'deposit'|'refund'|'link';target:Target;note?:string};
type Profile={id:string;name:string;phone:string|null;email:string|null};

function Profiles({initial}:{initial?:string}) {
  const [q,setQ]=useState(''),[options,setOptions]=useState<Profile[]>([]),[chosen,setChosen]=useState(initial||''),[error,setError]=useState('');
  const [looking,setLooking]=useState(true);
  const query=q.trim();
  useEffect(()=>{
    const c=new AbortController();
    const timer=setTimeout(()=>{
      request<{profiles:Profile[]}>('/api/reservations?profiles=1&q='+encodeURIComponent(query),undefined,c.signal)
        .then(r=>{if(!c.signal.aborted)setOptions(r.profiles);})
        .catch(e=>{if(!c.signal.aborted)setError(errorText(e));})
        .finally(()=>{if(!c.signal.aborted)setLooking(false);});
    },query?180:0);
    return()=>{clearTimeout(timer);c.abort();};
  },[query]);
  return <fieldset className={css.clientPicker}><legend>Картка клієнта</legend>
    <label>Знайти картку<input value={q} onChange={e=>{
      const text=e.target.value;
      if(query!==text.trim()){setChosen('');setLooking(true);setError('');setOptions([]);}
      setQ(text);
    }} placeholder='Ім’я або прізвище'/></label>
    <label>Вибрати клієнта<select name='client_id' required value={chosen} onChange={e=>setChosen(e.target.value)}>
      <option value=''>{looking?'Шукаємо…':options.length?'Оберіть картку':'Карток не знайдено'}</option>
      {initial&&!options.some(p=>p.id===initial)&&<option value={initial}>Поточний клієнт</option>}
      {options.map(v=><option key={v.id} value={v.id}>{v.name}{v.phone?' · '+v.phone:v.email?' · '+v.email:''}</option>)}
    </select></label>
    {error&&<small role='alert'>{error}</small>}<small>Якщо картки ще немає, додайте її у вкладці «Клієнти».</small>
  </fieldset>;
}
function Editor({mode,onClose,onDone}:{mode:EditMode;onClose:()=>void;onDone:()=>void}) {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[partId]=useState(()=>crypto.randomUUID()),[linkId]=useState(()=>crypto.randomUUID());
  const isProfile=mode.type==='client',isOrder=mode.type==='order';
  const title=isProfile?(mode.client?.source==='client'?'Редагувати клієнта':'Картка клієнта'):isOrder?(mode.order?'Редагувати замовлення':'Нове замовлення'):
    mode.type==='link'?'Пов’язати з клієнтом':mode.type==='comment'?'Додати коментар':mode.type==='refund'?'Записати повернення':'Записати завдаток';
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();if(busy)return;setBusy(true);setError('');
    const fields=Object.fromEntries(new FormData(e.currentTarget));
    const attached='target' in mode?mode.target:undefined;
    const edit=isOrder?mode.order:isProfile&&mode.client?.source==='client'?{id:mode.client.source_id,version:mode.client.version}:undefined;
    try {
      const result=await request<{id:string}>('/api/reservations',{...fields,...attached,id:attached?.id||edit?.id,version:edit?.version,action:mode.type,requestId:partId});
      if(isProfile&&mode.link)await request('/api/reservations',{action:'link',...mode.link,client_id:result.id,requestId:linkId});
      onDone();
    } catch(e){setError(errorText(e));setBusy(false);}
  }
  return <Dialog title={title} onClose={()=>{if(!busy)onClose();}}>
    <form onSubmit={submit} className={css.form}>
      {isProfile&&<><label>Ім’я або компанія<input name='name' required minLength={2} maxLength={160} defaultValue={mode.client?.name||''}/></label>
        <div className={css.two}><label>Телефон<input name='phone' type='tel' maxLength={50} defaultValue={mode.client?.phone||''}/></label>
        <label>Пошта<input name='email' type='email' maxLength={254} defaultValue={mode.client?.email||''}/></label></div></>}
      {isOrder&&<><label>Назва замовлення<input name='title' required minLength={2} maxLength={160} defaultValue={mode.order?.title||''}/></label>
        <Profiles initial={mode.order?.client_id}/>
        <div className={css.two}><label>Дата<input type='date' name='date' required defaultValue={mode.order?.service_date||todayKyiv()}/></label>
        <label>Статус<select name='status' defaultValue={mode.order?.status||'tentative'}>{statuses.map(v=><option key={v} value={v}>{statusLabel[v]}</option>)}</select></label></div>
        <label>Вартість у гривнях<input name='amount' inputMode='decimal' defaultValue={mode.order?.total_minor!=null?String(mode.order.total_minor/100):''} placeholder='0,00'/></label></>}
      {mode.type==='link'&&<Profiles/>}
      {(mode.type==='deposit'||mode.type==='refund')&&<><div className={css.two}>
        <label>Сума у гривнях<input name='amount' inputMode='decimal' placeholder='0,00' required/></label>
        <label>Спосіб<select name='method' required>{Object.entries(methodLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label></div>
        <small>Це обліковий запис. Гроші не списуються й не повертаються автоматично.</small></>}
      {mode.type!=='link'&&<label>{mode.type==='comment'?'Коментар':'Примітка'}<textarea name='note' rows={3} required={mode.type==='comment'} maxLength={2000}
        defaultValue={isProfile&&mode.client?.source==='client'?mode.client.note||'':isOrder?mode.order?.note||'':mode.type==='comment'?mode.note||'':''}/></label>}
      {error&&<p className={css.error} role='alert'>{error}</p>}
      <div className={css.actions}><button type='button' className={css.ghost} onClick={onClose} disabled={busy}>Скасувати</button>
        <button className={css.primary} disabled={busy}>{busy?'Зберігаємо…':'Зберегти'}</button></div>
    </form>
  </Dialog>;
}
function Icon({name}:{name:'plus'|'search'|'more'|'tune'|'arrow'|'archive'|'calendar'|'person'|'comment'|'payment'|'order'|'hotel'|'event'|'pool'|'x'|'arrival'|'departure'}) {
  const lines={
    plus:'M5 12h14M12 5v14',search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5',
    more:'M5 12h.3M12 12h.3M19 12h.3',tune:'M3 7h4m6 0h8M3 17h9m6 0h3M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm5 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    arrow:'m9 5 7 7-7 7',archive:'M3 4h18v4H3zM5 8v10q0 2 2 2h10q2 0 2-2V8M10 12h4',
    calendar:'M4 7q0-2 2-2h12q2 0 2 2v11q0 2-2 2H6q-2 0-2-2ZM8 3v4m8-4v4M4 10h16',
    person:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 20c0-8 16-8 16 0',
    payment:'M3 7q0-2 2-2h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2ZM3 10h18M7 15h2',
    comment:'M3 7q0-3 3-3h12q3 0 3 3v8q0 3-3 3h-7l-6 3v-3q-2-1-2-3ZM8 11h8',
    order:'M6 4h12v17l-3-2-3 2-3-2-3 2ZM9 9h6m-6 5h4',
    arrival:'M13 4h5q2 0 2 2v12q0 2-2 2h-5M3 12h12m-5-5 5 5-5 5',
    departure:'M11 4H6Q4 4 4 6v12q0 2 2 2h5M9 12h12m-5-5 5 5-5 5',
    hotel:'M3 19V6m18 13v-5q0-3-3-3H9q-1 0-1-1T6 8H3m0 7h18',
    event:'M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z',
    pool:'M3 9q3-3 6 0t6 0 6 0M3 15q3-3 6 0t6 0 6 0',x:'M6 6l12 12M6 18 18 6'
  };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name==='more'?3.5:1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={lines[name]}/></svg>;
}
const fullDay=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'long',timeZone:'Europe/Kyiv'});
const compactDate=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',timeZone:'Europe/Kyiv'});
const shortDay=(s:string)=>compactDate.format(new Date(s+'T12:00:00Z'));
const months=new Intl.DateTimeFormat('uk-UA',{month:'long',year:'numeric',timeZone:'Europe/Kyiv'});
const titleCase=(s:string)=>s[0].toLocaleUpperCase('uk')+s.slice(1);
const monthName=(s:string)=>titleCase(months.format(new Date(s.slice(0,7)+'-01T12:00:00Z')));
const dateRange=(row:RecordRow)=>{
  const {start_date:a,end_date:b}=row;
  if(!b||a===b)return shortDay(a);
  if(a.slice(0,4)!==b.slice(0,4))return fmtDay(a)+' → '+fmtDay(b);
  return (a.slice(0,7)===b.slice(0,7)?Number(a.slice(-2)):shortDay(a))+' → '+shortDay(b);
};
function RecordSummary({row,onClick,today,grouped=false}:{row:RecordRow;onClick:()=>void;today?:string;grouped?:boolean}) {
  const hotel=row.hotel==='manor'&&grouped?'Маєток':row.hotel?hotelNames[row.hotel]:null;
  const isStay=row.source==='internal'||row.source==='online';
  const room=isStay?row.title.match(/^(?:Номер\s*№?|№)\s*(\d{1,3})$/iu)?.[1]:undefined;
  const glyph=isStay?'hotel':row.source==='order'?'order':row.source==='pool'?'pool':'event';
  const status=statusLabel[row.status]||row.status;
  const label=row.client_name||row.title;
  const detail=[row.client_name&&!room?row.title:null,hotel,row.source==='online'?'Онлайн':null,
    row.source==='order'?'Замовлення':null,row.source==='pool'?'Басейн':null].filter(Boolean).join(' · ');
  const dates=grouped?(isStay&&row.end_date===today?'з '+shortDay(row.start_date):
    isStay&&row.end_date?'до '+shortDay(row.end_date):row.end_date&&row.end_date!==row.start_date?dateRange(row):''):
    today?dateRange(row):fmtDay(row.start_date);
  const details=[detail,dates,!grouped&&row.code].filter(Boolean).join(' · ');
  const showStatus=status&&(!grouped||row.status!=='active');
  return <button className={css.entry} onClick={onClick}>
    <span className={css.unit}>{room?<span aria-label={'Номер '+room}>{room}</span>:<Icon name={glyph}/>}</span>
    <span className={css.description}>
      <strong>{label}</strong>
      <span className={css.metadata}>
        {details&&<span>{details}</span>}
        {row.total_minor!=null&&<b>{money(row.total_minor)}</b>}
        {showStatus&&<em className={css.status} data-status={row.status}>{status}</em>}
      </span>
    </span>
    <span className={css.arrow}><Icon name="arrow"/></span>
  </button>;
}

function TodayList({groups,today,expand,open,embedded}:{groups:ReturnType<typeof makeAgenda>;today:string;expand:boolean;open:(target:Target)=>void;embedded:boolean}) {
  const [overrides,setOverrides]=useState<Record<string,boolean>>({});
  const [long,setLong]=useState<Record<string,boolean>>({});
  const [compact,setCompact]=useState(false);
  const agenda=useRef<HTMLDivElement>(null);
  // A long departure list must not push today's arrivals far below the first screen.
  // Measure the available content width, including split view and the desk sidebar.
  useEffect(()=>{
    if(!agenda.current||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(([entry])=>{
      const width=entry.contentRect.width;
      if(width>0)setCompact(width<600);
    });
    observer.observe(agenda.current);
    return()=>observer.disconnect();
  },[]);
  const limit=compact&&groups.length>1?3:5;
  return <div ref={agenda} className={css.agenda}>{groups.map(({key,items})=>{
    const expanded=overrides[key]??(expand||groups.length===1||!['stay','pool'].includes(key));
    const visible=long[key]||expand?items:items.slice(0,limit);
    return <section key={key} className={css.block} data-group={key}>
      <h3><button className={css.groupToggle} aria-expanded={expanded} aria-controls={'group-'+key}
        onClick={()=>setOverrides(v=>({...v,[key]:!expanded}))}>
        {!embedded&&<i className={css.symbol}><Icon name={key==='stay'?'hotel':key}/></i>}
        {dayTitles[key]}<span>{items.length}</span><Icon name="arrow"/>
      </button></h3>
      <div id={'group-'+key} hidden={!expanded}>
        {expanded&&visible.map(row=><RecordSummary key={row.source+row.id} row={row} grouped today={today}
          onClick={()=>open({source:row.source,id:row.id})}/>)}
        {expanded&&items.length>limit&&!expand&&<button className={css.reveal}
          aria-expanded={!!long[key]} aria-label={(long[key]?'Показати менше':'Показати ще '+(items.length-limit))+' · '+dayTitles[key]}
          onClick={()=>setLong(v=>({...v,[key]:!v[key]}))}>
          {long[key]?'Показати менше':'Показати ще '+(items.length-limit)}
        </button>}
      </div>
    </section>;
  })}</div>;
}

type OpenCalendar=(hotel:Hotel,day:string,room?:number,create?:boolean)=>void;
function numberFromTitle(title:string) {
  const house=title.match(/^Будиночок\s*([123])(?:\s|$)/iu);
  if(house)return 900+Number(house[1]);
  return Number(title.match(/^(?:Номер\s*№?|№)\s*(\d{1,3})$/iu)?.[1])||undefined;
}
function RecordDetail({target,onClose,onEdit,refresh,aiDraft,onCalendar}:{onCalendar?:OpenCalendar;target:Target;onClose:()=>void;onEdit:(e:EditMode)=>void;refresh:number;aiDraft:string}) {
  const [value,setValue]=useState<Detail|null>(null),[error,setError]=useState('');
  useEffect(()=>{const c=new AbortController();setError('');request<Detail>('/api/reservations?source='+target.source+'&id='+target.id,undefined,c.signal)
    .then(r=>{if(!c.signal.aborted)setValue(r);}).catch(e=>{if(!c.signal.aborted)setError(errorText(e));});return()=>c.abort();},[target,refresh]);
  const row=value?.record;
  const contact:ClientRow|undefined=row?.client_name?{id:'',source:row.source,source_id:row.id,name:row.client_name,phone:row.phone,email:row.email,note:null,last_date:row.start_date,version:null}:undefined;
  return <Dialog title={row?.title||'Запис журналу'} onClose={onClose}>
    {error?<p className={css.error} role='alert'>{error}</p>:!row?<p role='status'>Завантажуємо…</p>:<>
      <p className={css.eyebrow}>{row.hotel?hotelNames[row.hotel]+' · ':''}{sourceLabel[row.source]}{row.code?' · '+row.code:''} · {statusLabel[row.status]||row.status}</p>
      <div className={css.facts}><section><h3>Клієнт</h3><strong>{row.client_name||'Не вказано'}</strong>{row.phone&&<p>{row.phone}</p>}{row.email&&<p>{row.email}</p>}</section>
        <section><h3>Дата</h3><strong>{fmtDay(row.start_date)}</strong>{row.end_date&&<p>до {fmtDay(row.end_date)}</p>}{row.total_minor!=null&&<p>Вартість {money(row.total_minor)}</p>}</section></div>
      {row.note&&<p className={css.note}>{row.note}</p>}
      <div className={css.actions}>
        {onCalendar&&row.hotel&&(row.source==='internal'||row.source==='online')&&
          <button className={css.ghost} onClick={()=>onCalendar(row.hotel!,row.start_date,
            numberFromTitle(row.title))}><Icon name="calendar"/>Відкрити в шахматці</button>}
        {value?.order&&<button className={css.ghost} onClick={()=>onEdit({type:'order',order:value.order||undefined})}>Редагувати</button>}
        {row.source!=='order'&&!row.client_id&&contact&&<button className={css.ghost} onClick={()=>onEdit({type:'client',client:contact,link:target})}>Створити картку</button>}
        {row.source!=='order'&&<button className={css.ghost} onClick={()=>onEdit({type:'link',target})}>Пов’язати картку</button>}
        <button className={css.ghost} onClick={()=>onEdit({type:'comment',target,note:aiDraft})}><Icon name="comment"/>Коментар</button>
        <button className={css.ghost} onClick={()=>onEdit({type:'refund',target})}>Повернення</button>
        <button className={css.primary} onClick={()=>onEdit({type:'deposit',target})}><Icon name="payment"/>Записати завдаток</button>
      </div>
      <h3>Оплати й коментарі</h3>
      {row.online_paid_minor!=null&&<p className={css.note}>Онлайн-оплата · {money(row.online_paid_minor)}</p>}
      {value?.activity.length?value.activity.map(r=><div className={css.event} key={r.id}><strong>{eventLabel[r.kind]||r.kind}{r.amount_minor!=null?' · '+money(r.amount_minor):''}</strong>
        <small>{fmtDay(r.created_at)}{r.actor?' · '+r.actor:''}{r.method?' · '+(methodLabel[r.method]||r.method):''}</small>{r.note&&<p>{r.note}</p>}</div>):<p className={css.dim}>Додаткових записів ще немає.</p>}
    </>}
  </Dialog>;
}
function ClientDetail({client,onClose,onRecord,onEdit}:{client:ClientRow;onClose:()=>void;onRecord:(t:Target)=>void;onEdit:()=>void}) {
  const [records,setRecords]=useState<RecordRow[]|null>(null),[error,setError]=useState('');
  useEffect(()=>{const c=new AbortController();request<{records:RecordRow[]}>('/api/reservations?client=1&id='+client.source_id,undefined,c.signal).then(r=>{if(!c.signal.aborted)setRecords(r.records);})
    .catch(e=>{if(!c.signal.aborted)setError(errorText(e));});return()=>c.abort();},[client.source_id]);
  return <Dialog title={client.name} onClose={onClose}><section className={css.facts}>
    <div><h3>Телефон</h3><p>{client.phone||'Не вказано'}</p></div><div><h3>Пошта</h3><p>{client.email||'Не вказано'}</p></div></section>
    {client.note&&<p className={css.note}>{client.note}</p>}
    <button className={css.ghost} onClick={onEdit}>Редагувати картку</button>
    <h3>Пов’язані бронювання й замовлення</h3>
    {error?<p role='alert'>{error}</p>:!records?<p role='status'>Завантажуємо…</p>:records.length?records.map(r=><RecordSummary key={r.source+r.id} row={r} onClick={()=>onRecord({source:r.source,id:r.id})}/>):<p className={css.dim}>Немає пов’язаних записів.</p>}
  </Dialog>;
}
function Assistant({section,onClose,onDraft}:{section:Section;onClose:()=>void;onDraft:(s:string)=>void}) {
  const [prompt,setPrompt]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[draft,setDraft]=useState<string|null>(null),[error,setError]=useState('');
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();if(!prompt.trim()||busy)return;setBusy(true);setError('');setMessage('');setDraft(null);
    try {const r=await request<{message:string;draft:string|null}>('/api/reservations/ai',{section,prompt});setMessage(r.message);setDraft(r.draft);}
    catch (e){setError(errorText(e));}finally{setBusy(false);}
  }
  return <Dialog title='AI-асистент журналу' onClose={onClose}><p className={css.eyebrow}>{sectionLabel[section]}</p>
    <p className={css.dim}>OpenAI отримує ваш запит і загальні лічильники. Не додавайте приватних даних у запит. Асистент не зберігає зміни.</p>
    <button className={css.ghost} onClick={()=>setPrompt(promptExamples[section])}>{promptExamples[section]}</button>
    <form onSubmit={submit} className={css.form}><label>Запит<textarea value={prompt} onChange={e=>setPrompt(e.target.value)} maxLength={1200} rows={3} required/></label>
      <button className={css.primary} disabled={busy}>{busy?'Опрацьовуємо…':'Запитати'}</button></form>
    {error&&<p role='alert' className={css.error}>{error}</p>}
    {message&&<p className={css.note} role='status'>{message}</p>}
    {draft&&<><p className={css.note}>{draft}</p><button className={css.ghost} onClick={()=>onDraft(draft)}>Використати як чернетку</button></>}
  </Dialog>;
}

const categories=[
  ['','Усі'],['hotel','Готель'],['order','Замовлення'],['banquet','Банкети'],
  ['wedding','Весілля'],['event','Усі події'],['pool','Басейн']
] as const;
const halls=[['hall1','Зала 1'],['hall2','Зала 2'],['hall3','Зала 3'],['palace','Палац'],['other','Інші та без зали']] as const;
const periods={active:'Сьогодні й надалі',current:'Сьогодні',upcoming:'Майбутні',archive:'Архів'};
type Period=keyof typeof periods;
type ScheduleFilters={category:string;venue:string;hotel:string;origin:string;month:string};
const defaults:ScheduleFilters={category:'',venue:'',hotel:'',origin:'',month:''};
type Pane='more'|'new'|'filters'|'event'|null;
const isEvent=(category:string)=>['event','banquet','wedding'].includes(category);
function FilterForm({value,period,onClose,apply}:{value:ScheduleFilters;period:Period;onClose:()=>void;apply:(v:ScheduleFilters,p:Period)=>void}) {
  const [f,set]=useState(value);
  const [time,choose]=useState(period);
  return <Dialog title="Фільтри" onClose={onClose}>
    <form className={css.form} onSubmit={e=>{e.preventDefault();apply(f,time);}}>
      <label>Період<select value={time} onChange={e=>{choose(e.target.value as Period);if(e.target.value==='current')set({...f,month:''});}}>
        <option value="active">Сьогодні й надалі</option><option value="current">Тільки сьогодні</option>
        <option value="upcoming">Тільки майбутні</option><option value="archive">Архів</option>
      </select></label>
      <label>Категорія<select value={f.category} onChange={e=>set({...defaults,month:f.month,category:e.target.value})}>
        {categories.map(([k,label])=><option key={k} value={k}>{label}</option>)}
      </select></label>
      {f.category==='hotel'&&<>
        <label>Готель<select value={f.hotel} onChange={e=>set({...f,hotel:e.target.value})}>
          <option value="">Обидва готелі</option><option value="manor">{hotelNames.manor}</option><option value="opal">{hotelNames.opal}</option>
        </select></label>
        <label>Джерело<select value={f.origin} onChange={e=>set({...f,origin:e.target.value})}>
          <option value="">Усі джерела</option><option value="internal">Шахматка</option><option value="online">Онлайн</option>
        </select></label>
      </>}
      {(isEvent(f.category)||!f.category)&&<label>Місце події<select value={f.venue} onChange={e=>set({...f,category:f.category||'event',venue:e.target.value})}>
        <option value="">Усі місця</option>{halls.map(([v,label])=><option key={v} value={v}>{label}</option>)}
      </select></label>}
      <label>Місяць<input type="month" value={f.month} min="2020-01" max="2099-12" placeholder="РРРР-ММ" pattern="20[0-9]{2}-(0[1-9]|1[0-2])" onChange={e=>{set({...f,month:e.target.value});if(time==='current'&&e.target.value)choose('active');}}/></label>
      <div className={css.actions}><button type="button" className={css.ghost} onClick={()=>apply(defaults,period)}>Скинути</button>
        <button className={css.primary}>Застосувати</button></div>
    </form>
  </Dialog>;
}

function dayGroup(day:string,today:string,archive:boolean) {
  if(archive)return monthName(day);
  if(day<=today)return 'Сьогодні · '+shortDay(today);
  if(day===addDays(today,1))return 'Завтра · '+shortDay(day);
  const formatter=day.slice(0,4)===today.slice(0,4)?weekdayDate:weekdayDateWithYear;
  return titleCase(formatter.format(new Date(day+'T12:00:00Z')));
}
const countText=(n:number)=>{
  const key=plurals.select(n);
  return n+' '+(key==='one'?'запис':key==='few'?'записи':'записів');
};

export type JournalStart={focus?:DayGroup;confirmed?:boolean;create?:boolean;upcomingEvents?:boolean};
type JournalProps={
  name:string;aiEnabled:boolean;embedded?:boolean;start?:JournalStart;onCalendar?:OpenCalendar;
  active?:boolean;defaultHotel?:Hotel;defaultDay?:string;
};
export function Journal({name,aiEnabled,embedded=false,start,onCalendar,active=true,defaultHotel='manor',defaultDay}:JournalProps) {
  const [focus,setFocus]=useState(start?.focus);
  const [section,setSection]=useState<Section>('bookings'),[search,setSearch]=useState(''),[q,setQ]=useState(''),[filter,setFilter]=useState(''),[page,setPage]=useState(0);
  const [rows,setRows]=useState<Row[]>([]),[total,setTotal]=useState(0),[pending,setPending]=useState(true),[error,setError]=useState(''),[revision,refresh]=useState(0);
  const [target,setTarget]=useState<Target|null>(null),[client,setClient]=useState<ClientRow|null>(null),[editor,setEditor]=useState<EditMode|null>(null),[assistant,setAssistant]=useState(false),[draft,setDraft]=useState('');
  const [period,setPeriod]=useState<Period>(start?.upcomingEvents?'upcoming':'current'),[filters,setFilters]=useState(
    start?.upcomingEvents?{...defaults,category:'event'}:defaults);
  const [pane,setPane]=useState<Pane>(start?.create?'new':null),[today,setToday]=useState(todayKyiv);
  const list=useRef<HTMLElement>(null),searchField=useRef<HTMLInputElement>(null);
  const schedule=section==='bookings',archive=period==='archive';
  const isActivity=section==='payments'||section==='comments';
  const {category,hotel,month,venue,origin}=schedule?filters:defaults;
  const daily=schedule&&period==='current';
  const workspace=Boolean(onCalendar);
  const agenda=useMemo(()=>{
    if(!daily)return [];
    const groups=makeAgenda(rows.filter((r):r is RecordRow=>'start_date' in r),today);
    if(!focus)return groups;
    const group=groups.find(g=>g.key===focus);
    if(!group)return [];
    const items=start?.confirmed?group.items.filter(row=>row.status==='confirmed'):group.items;
    return items.length?[{key:focus,items}]:[];
  },[daily,rows,today,focus,start?.confirmed]);
  const visibleTotal=daily&&focus?(agenda[0]?.items.length??0):total;
  const bookingHotel=isHotel(hotel)?hotel:defaultHotel;
  const bookingDay=defaultDay||today;
  const openCalendar:OpenCalendar=(h,d,r,create)=>{
    setPane(null);setTarget(null);setClient(null);
    onCalendar?.(h,d,r,create);
  };
  const edited=()=>{
    if(onCalendar)window.dispatchEvent(new Event('pm:refresh'));
    else refresh(n=>n+1);
  };
  const filterCount=[venue,month,hotel,origin,category,focus,period==='active'].filter(Boolean).length;
  const narrowed=!!(venue||month||hotel||origin||category);
  const hasFilters=!!(search||q||filter||(schedule&&filterCount));
  const venueName=halls.find(h=>h[0]===venue)?.[1];
  const bookingURL='/reservations?view=calendar'+(embedded?'&app=1':'')+(hotel?'&hotel='+hotel:'');
  const pageTitle=schedule?(daily?fullDay.format(new Date(today+'T12:00:00Z')):periods[period]):sectionLabel[section];
  const apply=(f:ScheduleFilters,p:Period)=>{
    setFocus(undefined);setFilters(f);setPeriod(p);setSection('bookings');setPage(0);setPane(null);
    if(!schedule){setSearch('');setQ('');setFilter('');}
  };
  function clearSearch(){
    setSearch('');setQ('');setPage(0);
  }
  function resetFilters(){
    clearSearch();setFilter('');
    if(schedule)apply(defaults,period==='active'?'current':period);
  }
  const select=(s:Section)=>{
    setFocus(undefined);setPane(null);setSearch('');setQ('');setFilter('');setPage(0);setSection(s);
  };
  useEffect(()=>{
    const id=setTimeout(()=>{if(q!==search.trim()){setQ(search.trim());setPage(0);}},240);
    return()=>clearTimeout(id);
  },[search,q]);
  // Keep the previous list during a background check, never across filters or dates.
  const queryKey=JSON.stringify([section,q,filter,month,hotel,venue,origin,category,page,period]);
  const [loadedKey,setLoadedKey]=useState('');
  const ready=loadedKey===queryKey;
  const lastLoaded=useRef(0),inFlight=useRef(false),invalidated=useRef(false);
  useEffect(()=>{
    const c=new AbortController();setPending(true);setError('');
    inFlight.current=true;invalidated.current=false;
    const p=new URLSearchParams({section,q,filter:schedule?origin||category:filter,page:String(page)});
    if(schedule){p.set('period',period);p.set('month',month);p.set('hotel',hotel);p.set('venue',venue);}
    const result=daily?readToday(index=>{
      p.set('page',String(index));
      return request<TodayPage>('/api/reservations?'+p,undefined,c.signal);
    }):request<{rows:Row[];total:number;today?:string}>('/api/reservations?'+p,undefined,c.signal);
    result
      .then(r=>{
        if(c.signal.aborted)return;
        if(page>0&&page*journalPageSize>=r.total){setPage(Math.max(0,Math.ceil(r.total/journalPageSize)-1));return;}
        setRows(r.rows);setTotal(r.total);
        setToday(r.today||todayKyiv());setLoadedKey(queryKey);lastLoaded.current=Date.now();
      }).catch(e=>{if(!c.signal.aborted){setError(errorText(e));setRows([]);setTotal(0);lastLoaded.current=0;}})
      .finally(()=>{if(!c.signal.aborted){setPending(false);inFlight.current=false;}});
    return()=>{c.abort();inFlight.current=false;};
  },[queryKey,revision]);
  useEffect(()=>{
    const wake=()=>{
      if(!active||document.hidden)return;
      // The embedded app sends a synthetic visibilitychange for explicit reloads.
      if(invalidated.current||embedded||(!inFlight.current&&(todayKyiv()!==today||Date.now()-lastLoaded.current>=15000)))refresh(n=>n+1);
    };
    const changed=()=>{invalidated.current=true;wake();};
    if(workspace){
      window.addEventListener('pm:refresh',changed);
      wake();
    }
    const id=setInterval(()=>{if(active&&todayKyiv()!==today&&!inFlight.current)wake();},30000);
    document.addEventListener('visibilitychange',wake);
    return()=>{clearInterval(id);document.removeEventListener('visibilitychange',wake);window.removeEventListener('pm:refresh',changed);};
  },[today,active,embedded,workspace]);
  const open=useCallback((t:Target)=>{setClient(null);setTarget(t);},[]);
  const edit=(mode:EditMode)=>{setPane(null);setEditor(mode);};
  function advance(delta:number){setPage(p=>p+delta);list.current?.scrollIntoView({block:'start'});}
  const moreItems=[['clients','person'],['payments','payment'],['comments','comment']] as const;
  const showAssistant=aiEnabled&&!embedded&&!onCalendar;
  // Typing and opening a dialog should not reformat or regroup the visible page.
  const content=useMemo(()=>{
    if(!ready||error)return null;
    if(daily)return agenda.length?<TodayList key={JSON.stringify([today,filters,q,focus])} groups={agenda}
      today={today} expand={!!q||narrowed} open={open} embedded={embedded&&!workspace}/>:null;
    return rows.map((row,i)=>{
      if('name' in row)return <button className={css.row} key={row.id} onClick={()=>row.source==='client'?setClient(row):open({source:row.source,id:row.source_id})}>
        <span><strong>{row.name}</strong><small>{[row.phone,row.email].filter(Boolean).join(' · ')||'Контакти не вказано'}</small></span>
        <span>{row.source==='client'?'Картка клієнта':sourceLabel[row.source]}{row.last_date&&<small>{fmtDay(row.last_date)}</small>}</span></button>;
      if('kind' in row)return <button key={row.id} className={css.row} onClick={()=>open({source:row.source,id:row.source_id})}>
        <span><strong>{eventLabel[row.kind]||row.kind}{row.amount_minor!=null?' · '+money(row.amount_minor):''}</strong><small>{row.note||sourceLabel[row.source]}</small></span>
        <span>{row.created_at?fmtDay(row.created_at):'Дата відсутня'}<small>{row.actor||sourceLabel[row.source]}</small></span></button>;
      const previous=rows[i-1];
      const group=dayGroup(row.start_date,today,archive);
      const first=!previous||!('start_date' in previous)||dayGroup(previous.start_date,today,archive)!==group;
      return <Fragment key={row.source+row.id}>
        {first&&<h3 className={css.group}>{group}</h3>}
        <RecordSummary row={row} today={archive?undefined:today} onClick={()=>open({source:row.source,id:row.id})}/>
      </Fragment>;
    });
  },[ready,error,daily,today,filters,q,focus,agenda,rows,narrowed,open,embedded,workspace,archive]);
  return <main className={css.shell} data-embedded={embedded} data-workspace={workspace}>
    {!embedded&&!onCalendar&&<header className={css.top}><div><p className={css.eyebrow}>Підгорецький Маєток · Опал</p><h1>Електронний журнал</h1></div>
      <div className={css.actions}><span className={css.dim}>{name}</span><a href={bookingURL} className={css.ghost}>Шахматка</a><button className={css.ghost} onClick={()=>signOut().catch(e=>setError(errorText(e)))}>Вийти</button></div></header>}
    <div className={css.searchBar}>
      <form role="search" onSubmit={e=>{e.preventDefault();setQ(search.trim());setPage(0);e.currentTarget.querySelector('input')?.blur();}}>
        <Icon name="search"/><input ref={searchField} type="search" autoComplete="off" enterKeyHint="search" aria-label="Пошук за ім’ям, телефоном або кодом" placeholder={archive&&schedule?'Пошук в архіві':'Ім’я, тел. чи код'} value={search}
          onChange={e=>setSearch(e.target.value)}/>
        {search&&<button type="button" className={css.clearSearch} aria-label="Очистити пошук"
          onClick={()=>{clearSearch();searchField.current?.focus({preventScroll:true});}}><Icon name="x"/></button>}
        {schedule&&<button type="button" className={css.tune} aria-label="Фільтри" aria-haspopup="dialog"
          aria-pressed={filterCount>0}
          onClick={()=>setPane('filters')}><Icon name="tune"/></button>}
      </form>
      <button className={css.add} aria-label="Додати запис" onClick={()=>section==='clients'?edit({type:'client'}):setPane('new')}><Icon name="plus"/><span>Додати</span></button>
    </div>
    <div className={css.tools}>
      <nav className={css.tabs} aria-label="Розділи журналу">
        {(['current','upcoming','archive'] as const).map(time=><button key={time} aria-pressed={schedule&&period===time}
          onClick={()=>apply({...filters,month:time==='current'?'':month},time)}>{periods[time]}</button>)}
      </nav>
      <button className={css.more} aria-label="Клієнти, завдатки та коментарі" aria-haspopup="dialog"
        aria-expanded={pane==='more'} onClick={()=>setPane('more')}><Icon name="more"/></button>
    </div>
    {onCalendar&&<nav className={css.shortcuts} aria-label="Додаткові розділи">
      {moreItems.map(([key,icon])=><button key={key} aria-pressed={section===key} onClick={()=>select(section===key?'bookings':key)}><Icon name={icon}/>{sectionLabel[key]}</button>)}
      {schedule&&<button className={css.bookNow} onClick={()=>openCalendar(bookingHotel,bookingDay,undefined,true)}>
        <Icon name="hotel"/>Бронювати номер
        <span>{bookingHotel==='manor'?'Маєток':hotelNames[bookingHotel]} · {shortDay(bookingDay)}</span><Icon name="arrow"/>
      </button>}
    </nav>}
    {schedule&&filterCount>0&&<div className={css.activeFilters}>
      {focus&&<button onClick={()=>setFocus(undefined)} aria-label={'Прибрати фільтр '+dayTitles[focus]}>{dayTitles[focus]}{start?.confirmed?' · Підтверджені':''}<Icon name="x"/></button>}
      {([['category',categories.find(c=>c[0]===category&&category)?.[1]],['venue',venueName],['month',month?monthName(month):''],['hotel',hotel?hotelNames[hotel as 'manor'|'opal']:''],['origin',origin?sourceLabel[origin as Source]:'']] as const)
        .map(([k,label])=>label&&<button key={k} aria-label={'Прибрати фільтр '+label} onClick={()=>apply(k==='category'?{...defaults,month}:{...filters,[k]:''},period)}>{label}<Icon name="x"/></button>)}
      {period==='active'&&<button aria-label={'Прибрати фільтр '+periods.active} onClick={()=>apply(filters,'current')}>{periods.active}<Icon name="x"/></button>}
      {(filterCount>1||search)&&<button className={css.clearAll} onClick={resetFilters}>Скинути все</button>}
    </div>}
    <section ref={list} className={css.panel} aria-busy={pending} aria-label={pageTitle}>
      <div className={css.panelHead}>
        <div><h2>{pageTitle}</h2><small aria-live="polite">{error?'':pending&&!ready?'Завантажуємо…':countText(visibleTotal)}</small></div>
        {schedule?<label className={css.kindSelect}>
          <span>{category?categories.find(c=>c[0]===category)?.[1]:'Усі типи'}</span><Icon name="arrow"/>
          <select aria-label="Категорія" value={category}
            onChange={e=>apply({...defaults,category:e.target.value,month,venue:isEvent(e.target.value)?venue:''},period)}>
            {categories.map(([key,label])=><option key={key} value={key}>{key?label:'Усі типи'}</option>)}
          </select>
        </label>:<select className={css.inlineChoice} aria-label="Джерело" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
          {section==='clients'?<><option value="">Усі клієнти</option><option value="profiles">Картки</option></>:<><option value="">Усі джерела</option>{sources.map(k=><option key={k} value={k}>{sourceLabel[k]}</option>)}</>}
        </select>}
      </div>
      {draft&&<div className={css.note}>Чернетка готова. Відкрийте запис та натисніть «Коментар». <button className={css.ghost} onClick={()=>setDraft('')}>Скинути</button></div>}
      {error&&<p className={css.error} role="alert">{error} <button className={css.ghost} onClick={()=>refresh(x=>x+1)}>Оновити</button></p>}
      {!error&&!pending&&ready&&!visibleTotal&&<div className={css.empty}>
        <p>{isActivity?'Записів не знайдено. Коментарі й завдатки додаються з картки бронювання або замовлення.':hasFilters?'За цими умовами записів немає.':schedule?(archive?'Архів порожній.':daily?'На сьогодні записів немає.':'Майбутніх записів немає.'):'Записів не знайдено.'}</p>
        {hasFilters&&<button className={css.ghost} onClick={resetFilters}>{q&&!filter&&!filterCount?'Очистити пошук':'Скинути фільтри'}</button>}
        {daily&&<button className={css.ghost} onClick={()=>apply(filters,'upcoming')}>{q?'Шукати в майбутніх':'Майбутні записи'}</button>}
        {schedule&&!archive&&q&&<button className={css.ghost} onClick={()=>apply(filters,'archive')}>Шукати в архіві</button>}
      </div>}
      {content}
      {ready&&!daily&&total>journalPageSize&&<footer className={css.actions}><button className={css.ghost} onClick={()=>advance(-1)} disabled={page===0}>Назад</button>
        <span>{page+1} з {Math.ceil(total/journalPageSize)}</span><button className={css.ghost} onClick={()=>advance(1)} disabled={(page+1)*journalPageSize>=total}>Далі</button></footer>}
    </section>
    {/* Park dialogs when changing tabs. Keep draft fields and idempotency keys in memory. */}
    <DialogActivity.Provider value={active}>
    {pane==='more'&&<Dialog title="Розділи журналу" onClose={()=>setPane(null)}>
      <div className={css.menu}>
        {moreItems.map(([s,glyph])=><button key={s} onClick={()=>select(s)}><Icon name={glyph}/>{sectionLabel[s]}<Icon name="arrow"/></button>)}
        {showAssistant&&<button onClick={()=>{setPane(null);setAssistant(true);}}><Icon name="event"/>AI-асистент<Icon name="arrow"/></button>}
      </div>
    </Dialog>}
    {pane==='new'&&<Dialog title="Додати запис" onClose={()=>setPane(null)}>
      <div className={css.menu}>
        {onCalendar?(['manor','opal'] as const).map(h=><button key={h} onClick={()=>openCalendar(h,bookingDay,undefined,true)}>
          <Icon name="hotel"/>Номер · {hotelNames[h]} · {shortDay(bookingDay)}<Icon name="arrow"/></button>):
          <a href={bookingURL}><Icon name="hotel"/>Бронювання номера<Icon name="arrow"/></a>}
        <button onClick={()=>setPane('event')}><Icon name="event"/>Банкет, весілля або інша подія<Icon name="arrow"/></button>
        <button onClick={()=>edit({type:'order'})}><Icon name="order"/>Замовлення<Icon name="arrow"/></button>
        <button onClick={()=>edit({type:'client'})}><Icon name="person"/>Картка клієнта<Icon name="arrow"/></button>
      </div>
    </Dialog>}
    {pane==='filters'&&<FilterForm value={filters} period={period} apply={apply} onClose={()=>setPane(null)}/>}
    {pane==='event'&&<EventEditor initialType={category==='banquet'||category==='wedding'?category:undefined}
      initialVenue={venue==='other'?undefined:venueName} onClose={()=>setPane(null)} onDone={id=>{setPane(null);edited();open({source:'event',id});}}/>}
    {active&&target&&!editor&&<RecordDetail onCalendar={onCalendar?openCalendar:undefined} target={target} refresh={revision} onClose={()=>setTarget(null)} onEdit={setEditor} aiDraft={draft}/>}
    {active&&client&&!editor&&<ClientDetail client={client} onClose={()=>setClient(null)} onRecord={open} onEdit={()=>setEditor({type:'client',client})}/>}
    {editor&&<Editor mode={editor} onClose={()=>setEditor(null)} onDone={()=>{if(editor.type==='comment')setDraft('');setEditor(null);setClient(null);edited();}}/>}
    {assistant&&showAssistant&&<Assistant section={section} onClose={()=>setAssistant(false)} onDraft={s=>{setDraft(s);setAssistant(false);select('bookings');}}/>}
    </DialogActivity.Provider>
  </main>;
}
