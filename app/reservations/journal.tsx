'use client';

import {useEffect,useState,useRef,type FormEvent} from 'react';
import {hotelNames,todayKyiv} from '@/lib/ops/types';
import {methodLabel,money,sectionLabel,sections,sourceLabel,sources,statuses,statusLabel,journalPageSize,type Activity,type ClientRow,type Order,type RecordRow,type Section,type Source} from '@/lib/reservations/types';
import css from './journal.module.css';

const fmtDay=(day:string)=>new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/Kyiv'}).format(new Date(day.length===10?day+'T12:00:00Z':day));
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

function Dialog({title,onClose,children}:{title:string;onClose:()=>void;children:React.ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[]);
  return <dialog ref={ref} className={css.dialog} onCancel={e=>{e.preventDefault();onClose();}} aria-label={title}>
    <header className={css.modalHead}><h2>{title}</h2><button className={css.ghost} onClick={onClose} aria-label='Закрити'>×</button></header>
    {children}
  </dialog>;
}
function Profiles({initial}:{initial?:string}) {
  const [q,setQ]=useState(''),[options,setOptions]=useState<Profile[]>([]),[chosen,setChosen]=useState(initial||''),[error,setError]=useState('');
  useEffect(()=>{const c=new AbortController();request<{profiles:Profile[]}>('/api/reservations?profiles=1&q='+encodeURIComponent(q),undefined,c.signal)
    .then(r=>{setOptions(r.profiles);setError('');}).catch(e=>{if(!c.signal.aborted)setError(errorText(e));});return()=>c.abort();},[q]);
  return <fieldset className={css.clientPicker}><legend>Картка клієнта</legend>
    <label>Знайти картку<input value={q} onChange={e=>setQ(e.target.value)} placeholder='Ім’я або прізвище'/></label>
    <label>Вибрати клієнта<select name='client_id' required value={chosen} onChange={e=>setChosen(e.target.value)}>
      <option value=''>Оберіть картку</option>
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
function RecordSummary({row,onClick}:{row:RecordRow;onClick:()=>void}) {
  return <button className={css.row} onClick={onClick}><span><strong>{row.client_name||row.title}</strong>
    <small>{row.client_name?row.title+' · ':''}{row.hotel?hotelNames[row.hotel]:sourceLabel[row.source]}{row.code?' · '+row.code:''}</small></span>
    <span>{fmtDay(row.start_date)}<small>{statusLabel[row.status]||row.status}{row.total_minor!=null?' · '+money(row.total_minor):''}</small></span></button>;
}
function RecordDetail({target,onClose,onEdit,refresh,aiDraft}:{target:Target;onClose:()=>void;onEdit:(e:EditMode)=>void;refresh:number;aiDraft:string}) {
  const [value,setValue]=useState<Detail|null>(null),[error,setError]=useState('');
  useEffect(()=>{const c=new AbortController();setError('');request<Detail>('/api/reservations?source='+target.source+'&id='+target.id,undefined,c.signal)
    .then(setValue).catch(e=>{if(!c.signal.aborted)setError(errorText(e));});return()=>c.abort();},[target,refresh]);
  const row=value?.record;
  const contact:ClientRow|undefined=row?.client_name?{id:'',source:row.source,source_id:row.id,name:row.client_name,phone:row.phone,email:row.email,note:null,last_date:row.start_date,version:null}:undefined;
  return <Dialog title={row?.title||'Запис журналу'} onClose={onClose}>
    {error?<p className={css.error} role='alert'>{error}</p>:!row?<p role='status'>Завантажуємо…</p>:<>
      <p className={css.eyebrow}>{sourceLabel[row.source]}{row.code?' · '+row.code:''} · {statusLabel[row.status]||row.status}</p>
      <div className={css.facts}><section><h3>Клієнт</h3><strong>{row.client_name||'Не вказано'}</strong>{row.phone&&<p>{row.phone}</p>}{row.email&&<p>{row.email}</p>}</section>
        <section><h3>Дата</h3><strong>{fmtDay(row.start_date)}</strong>{row.end_date&&<p>до {fmtDay(row.end_date)}</p>}{row.total_minor!=null&&<p>Вартість {money(row.total_minor)}</p>}</section></div>
      {row.note&&<p className={css.note}>{row.note}</p>}
      <div className={css.actions}>
        {value?.order&&<button className={css.ghost} onClick={()=>onEdit({type:'order',order:value.order||undefined})}>Редагувати</button>}
        {row.source!=='order'&&!row.client_id&&contact&&<button className={css.ghost} onClick={()=>onEdit({type:'client',client:contact,link:target})}>Створити картку</button>}
        {row.source!=='order'&&<button className={css.ghost} onClick={()=>onEdit({type:'link',target})}>Пов’язати картку</button>}
        <button className={css.ghost} onClick={()=>onEdit({type:'comment',target,note:aiDraft})}>Коментар</button>
        <button className={css.ghost} onClick={()=>onEdit({type:'refund',target})}>Повернення</button>
        <button className={css.primary} onClick={()=>onEdit({type:'deposit',target})}>Записати завдаток</button>
      </div>
      <h3>Оплати й коментарі</h3>
      {row.online_paid_minor!=null&&<p className={css.note}>Онлайн-оплата: {money(row.online_paid_minor)}</p>}
      {value?.activity.length?value.activity.map(r=><div className={css.event} key={r.id}><strong>{eventLabel[r.kind]||r.kind}{r.amount_minor!=null?' · '+money(r.amount_minor):''}</strong>
        <small>{fmtDay(r.created_at)}{r.actor?' · '+r.actor:''}{r.method?' · '+(methodLabel[r.method]||r.method):''}</small>{r.note&&<p>{r.note}</p>}</div>):<p className={css.dim}>Додаткових записів ще немає.</p>}
    </>}
  </Dialog>;
}
function ClientDetail({client,onClose,onRecord,onEdit}:{client:ClientRow;onClose:()=>void;onRecord:(t:Target)=>void;onEdit:()=>void}) {
  const [records,setRecords]=useState<RecordRow[]|null>(null),[error,setError]=useState('');
  useEffect(()=>{const c=new AbortController();request<{records:RecordRow[]}>('/api/reservations?client=1&id='+client.source_id,undefined,c.signal).then(r=>setRecords(r.records))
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
export function Journal({name,aiEnabled}:{name:string;aiEnabled:boolean}) {
  const [section,setSection]=useState<Section>('bookings'),[search,setSearch]=useState(''),[q,setQ]=useState(''),[filter,setFilter]=useState(''),[month,setMonth]=useState(''),[page,setPage]=useState(0);
  const [rows,setRows]=useState<Row[]>([]),[total,setTotal]=useState(0),[pending,setPending]=useState(true),[error,setError]=useState(''),[revision,refresh]=useState(0);
  const [target,setTarget]=useState<Target|null>(null),[client,setClient]=useState<ClientRow|null>(null),[editor,setEditor]=useState<EditMode|null>(null),[assistant,setAssistant]=useState(false),[draft,setDraft]=useState('');
  const isActivity=section==='payments'||section==='comments';
  useEffect(()=>{const c=new AbortController();setPending(true);setError('');
    const p=new URLSearchParams({section,q,filter,month,page:String(page)});
    request<{rows:Row[];total:number}>('/api/reservations?'+p,undefined,c.signal)
      .then(r=>{setRows(r.rows);setTotal(r.total);}).catch(e=>{if(!c.signal.aborted){setError(errorText(e));setRows([]);setTotal(0);}})
      .finally(()=>{if(!c.signal.aborted)setPending(false);});
    return()=>c.abort();
  },[section,q,filter,month,page,revision]);
  const select=(s:Section)=>{if(s===section)return;setPage(0);setFilter('');setMonth('');setSection(s);setRows([]);setPending(true);};
  const open=(t:Target)=>{setClient(null);setTarget(t);};
  return <main className={css.shell}>
    <header className={css.top}><div><p className={css.eyebrow}>Підгорецький Маєток · Опал</p><h1>Електронний журнал</h1></div>
      <div className={css.actions}><span className={css.dim}>{name}</span><a href='/reservations?view=calendar' className={css.ghost}>Шахматка</a><button className={css.ghost} onClick={()=>signOut().catch(e=>setError(errorText(e)))}>Вийти</button></div></header>
    <nav className={css.tabs} aria-label='Розділи журналу'>{sections.map(s=><button key={s} type='button' aria-pressed={section===s} onClick={()=>select(s)}>{sectionLabel[s]}</button>)}</nav>
    <div className={css.bar}><form role='search' onSubmit={e=>{e.preventDefault();setQ(search);setPage(0);}}>
      <input aria-label='Пошук у журналі' placeholder='Пошук за клієнтом, кодом або назвою' value={search} onChange={e=>{setSearch(e.target.value);if(!e.target.value){setQ('');setPage(0);}}}/>
      <button className={css.ghost}>Знайти</button></form>
      {section==='clients'?<select aria-label='Тип карток' value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}><option value=''>Усі клієнти</option><option value='profiles'>Збережені картки</option></select>:
        section!=='orders'&&<select aria-label='Джерело' value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}><option value=''>Усі джерела</option>{sources.filter(s=>section!=='bookings'||s!=='order').map(s=><option key={s} value={s}>{sourceLabel[s]}</option>)}</select>}
      {(section==='bookings'||section==='orders')&&<input type='month' aria-label='Місяць' value={month} onChange={e=>{setMonth(e.target.value);setPage(0);}}/>}
    </div>
    <section className={css.panel} aria-busy={pending}><div className={css.panelHead}><div><h2>{sectionLabel[section]}</h2><small>{pending?'Завантажуємо…':total+' записів'}</small></div>
      <div className={css.actions}>{aiEnabled&&<button className={css.ghost} onClick={()=>setAssistant(true)}>✧ AI-асистент</button>}
        {section==='clients'&&<button className={css.primary} onClick={()=>setEditor({type:'client'})}>Додати клієнта</button>}
        {section==='orders'&&<button className={css.primary} onClick={()=>setEditor({type:'order'})}>Нове замовлення</button>}
        {section==='bookings'&&<a href='/reservations?view=calendar' className={css.primary}>До шахматки</a>}
      </div></div>
      {draft&&<div className={css.note}>Чернетка готова. Відкрийте запис та натисніть «Коментар». <button className={css.ghost} onClick={()=>setDraft('')}>Скинути</button></div>}
      {error&&<p className={css.error} role='alert'>{error} <button className={css.ghost} onClick={()=>refresh(x=>x+1)}>Оновити</button></p>}
      {!error&&!pending&&!rows.length&&<p className={css.empty}>{isActivity?'Записів не знайдено. Коментарі й завдатки додаються з картки бронювання або замовлення.':'Записів не знайдено.'}</p>}
      {rows.map(row=>{
        if('name' in row)return <button className={css.row} key={row.id} onClick={()=>row.source==='client'?setClient(row):open({source:row.source,id:row.source_id})}>
          <span><strong>{row.name}</strong><small>{[row.phone,row.email].filter(Boolean).join(' · ')||'Контакти не вказано'}</small></span>
          <span>{row.source==='client'?'Картка клієнта':sourceLabel[row.source]}{row.last_date&&<small>{fmtDay(row.last_date)}</small>}</span></button>;
        if('kind' in row)return <button key={row.id} className={css.row} onClick={()=>open({source:row.source,id:row.source_id})}>
          <span><strong>{eventLabel[row.kind]||row.kind}{row.amount_minor!=null?' · '+money(row.amount_minor):''}</strong><small>{row.note||sourceLabel[row.source]}</small></span>
          <span>{row.created_at?fmtDay(row.created_at):'Дата відсутня'}<small>{row.actor||sourceLabel[row.source]}</small></span></button>;
        return <RecordSummary key={row.source+row.id} row={row} onClick={()=>open({source:row.source,id:row.id})}/>;
      })}
      {total>journalPageSize&&<footer className={css.actions}><button className={css.ghost} onClick={()=>setPage(p=>p-1)} disabled={page===0||pending}>Назад</button>
        <span>Сторінка {page+1} з {Math.ceil(total/journalPageSize)}</span><button className={css.ghost} onClick={()=>setPage(p=>p+1)} disabled={(page+1)*journalPageSize>=total||pending}>Далі</button></footer>}
    </section>
    {target&&!editor&&<RecordDetail target={target} refresh={revision} onClose={()=>setTarget(null)} onEdit={setEditor} aiDraft={draft}/>}
    {client&&!editor&&<ClientDetail client={client} onClose={()=>setClient(null)} onRecord={open} onEdit={()=>setEditor({type:'client',client})}/>}
    {editor&&<Editor mode={editor} onClose={()=>setEditor(null)} onDone={()=>{if(editor.type==='comment')setDraft('');setEditor(null);setClient(null);refresh(x=>x+1);}}/>}
    {assistant&&<Assistant section={section} onClose={()=>setAssistant(false)} onDraft={s=>{setDraft(s);setAssistant(false);select('bookings');}}/>}
  </main>;
}
