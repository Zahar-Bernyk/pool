'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { actionLabel, addDays, bookingBoardTitle, hotelNames, monthValid, moveMonth, normalizeChange, roomLabel, roomLayout, sharingLabel, todayKyiv, withoutLongDashes, type Calendar, type Change, type Entry, type Hotel, type Sharing } from '@/lib/ops/types';
import { isCalendarDay, MobileDayPicker, MobileRoomList } from './ops-mobile-calendar';
import OpsBatch, { bookingPhoto, type BulkDraft } from './ops-batch';
import { isBatchPrompt, type PlanLine } from '@/lib/ops/batch';
import { boardRequest, BoardError, nextHistory, readMonths, sameSession, type BoardIdentity } from './ops-requests';
import css from './ops.module.css';

function SparkIcon() {
  return <svg className={css.sparkIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
    <path d="M10 2.5C10.9 7 13 9.1 17.5 10C13 10.9 10.9 13 10 17.5C9.1 13 7 10.9 2.5 10C7 9.1 9.1 7 10 2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
  </svg>;
}

export function OpsLogin({configured}:{configured:boolean}) {
  const [firstName,setFirstName]=useState(''),[lastName,setLastName]=useState(''),[pin,setPin]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function signIn(e:FormEvent) {
    e.preventDefault();if(busy||!configured)return;setBusy(true);setError('');
    try {
      await boardRequest('/api/ops/access',{body:{action:'unlock',firstName,lastName,pin}});
      window.location.reload();
    } catch(e) {setPin('');setError(e instanceof Error?e.message:'Не вдалося увійти.');}
    finally{setBusy(false);}
  }
  return <main className={`${css.shell} ${css.login}`}>
    <section className={css.loginCard}>
      <div className={css.brandMark} aria-hidden="true"><i/><i/><i/><i/></div>
      <p className={css.eyebrow}>Підгорецький Маєток · Опал</p><h1>{bookingBoardTitle}</h1>
      <p className={css.muted}>Введіть ім’я, прізвище та PIN, щоб відкрити внутрішній календар.</p>
      <form className={css.form} onSubmit={signIn}>
        <div className={css.fields}>
          <label>Ім’я<input value={firstName} onChange={e=>setFirstName(e.target.value)} required autoComplete="given-name" maxLength={60} disabled={!configured||busy} /></label>
          <label>Прізвище<input value={lastName} onChange={e=>setLastName(e.target.value)} required autoComplete="family-name" maxLength={60} disabled={!configured||busy} /></label>
        </div>
        <label>PIN шахматки<input value={pin} onChange={e=>setPin(e.target.value)} required type="password" inputMode="numeric" pattern="[0-9]{4,12}" maxLength={12} autoComplete="off" disabled={!configured||busy} /></label>
        {!configured&&<p className={css.info} role="status">Вхід за PIN ще не налаштовано.</p>}
        {error&&<p role="alert" className={css.error}>{error}</p>}
        <button className={css.primary} disabled={busy||!configured}>{busy?'Входимо…':'Увійти'}</button>
      </form>
    </section>
  </main>;
}

const dateLabel=(date:string)=>date.split('-').reverse().join('.');
const calendarLabel=(month:string)=>new Intl.DateTimeFormat('uk-UA',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
const dowFmt=new Intl.DateTimeFormat('uk-UA',{weekday:'short',timeZone:'UTC'});
const arrivalsNoun=new Intl.PluralRules('uk');
type Selection={room:number;date:string};
type Draft={change:Change; id:string; hotel:Hotel; source:'manual'|'ai'; before?:PlanLine['before']};
type Reply=Partial<BulkDraft>&{message:string;scope?:string;usedHistory?:boolean;proposal?:Change;review?:Pick<PlanLine,'before'>};
type Message={text:string;side:'you'|'ai'};

type BoardProps={
  displayName:string; canEdit:boolean; journalMode?:boolean; embedded?:boolean;
  workspace?:boolean; initialHotel?:Hotel; initialDay?:string; initialRoom?:number; initialNew?:boolean;
  onContextChange?:(hotel:Hotel,day:string)=>void; onChat?:()=>void;
};

function weekDays(day:string) {
  const start=addDays(day,-new Date(day+'T00:00:00Z').getUTCDay());
  return Array.from({length:7},(_,index)=>addDays(start,index)).filter(isCalendarDay);
}

const weekFormat=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
function weekLabel(days:string[]) {
  return withoutLongDashes(weekFormat.formatRange(new Date(days[0]),new Date(days[days.length-1])));
}

// The old dialog (including any group plan) stays mounted and inert beneath
// this modal. No guest, draft or PIN information is written to browser storage.
function ResumeBoard({actor,journalMode,embedded,resume}:{
  actor:BoardIdentity;journalMode:boolean;embedded:boolean;resume:()=>Promise<void>;
}){
  const modal=useRef<HTMLDialogElement>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{modal.current?.showModal();},[]);
  async function signIn(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy)return;
    setError('');setBusy(true);
    try {
      if(!journalMode){
        const input=event.currentTarget.elements.namedItem('pin') as HTMLInputElement;
        const pin=input.value;
        input.value='';
        const name=actor.displayName;
        // Each half of a name may itself contain spaces. Both must fit the login limits.
        const split=name.indexOf(' ',Math.max(1,name.length-61));
        const session=await boardRequest<BoardIdentity>('/api/ops/access',{body:{
          action:'unlock',firstName:name.slice(0,split),lastName:name.slice(split+1),pin,
        }});
        if(!sameSession(actor,session)){
          setError(actor.role==='editor'?'Щоб продовжити редагування, введіть PIN редактора.':'Щоб повернутись до перегляду, введіть PIN для перегляду.');
          return;
        }
      }
      await resume();
    } catch(e) {
      setError(e instanceof BoardError&&e.status===401?'Увійдіть з тим самим обліковим записом і правами.':e instanceof Error?e.message:'Не вдалося відновити сеанс.');
    } finally {setBusy(false);}
  }
  return <dialog ref={modal} onCancel={e=>e.preventDefault()} className={`${css.dialog} ${css.resumeDialog}`} aria-labelledby="resume-title">
    <form className={`${css.dialogBody} ${css.form}`} onSubmit={signIn}>
      <h2 id="resume-title">Відновити сеанс</h2>
      <p>Сеанс завершився або змінився. Чернетка залишається в цій вкладці. Зміни потрібно підтвердити повторно.</p>
      {journalMode?<p className={css.muted}>{embedded?'Відновіть вхід у PMaietok і перевірте доступ.':<>
        <a href={window.location.pathname} target="_blank" rel="noopener noreferrer">Увійдіть у новій вкладці</a> та поверніться сюди.</>}</p>:
        <label>PIN · {actor.displayName}<input name="pin" type="password" required inputMode="numeric" pattern="[0-9]{4,12}" maxLength={12} autoComplete="off" disabled={busy}/></label>}
      {error&&<p className={css.error} role="alert">{error}</p>}
      <button type="submit" className={css.primary} disabled={busy}>{busy?'Перевіряємо…':journalMode?'Перевірити доступ':'Повернутися до календаря'}</button>
      <button type="button" className={css.ghost} disabled={busy} onClick={()=>window.location.reload()}>Перезавантажити без чернетки</button>
    </form>
  </dialog>;
}

function FindBooking({data,from,to,canEdit,onPick}:{
  data:Calendar;from:string;to:string;canEdit:boolean;onPick:(entry:Entry)=>void;
}){
  const [query,setQuery]=useState('');
  const key=(s:string)=>s.toLocaleLowerCase('uk').replace(/[’ʼ‘'№]/gu,'').trim();
  const term=key(query);
  const roomTitle=(entry:Entry)=>roomLabel(data.rooms.find(r=>r.number===entry.room)||{number:entry.room});
  const matches=term?data.entries.filter(e=>e.kind==='booking'&&e.check_in<=to&&e.check_out>from&&(
    key(roomTitle(e)).includes(term)||e.guests.some(guest=>key(guest).includes(term))
  )):[];
  return <div className={css.lookup}>
    <label>
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8"/><path d="m12.5 12.5 5 5" strokeLinecap="round"/>
      </svg>
      <input type="search" aria-label="Пошук бронювань за гостем або номером" placeholder={addDays(from,7)<=to?'Гість або номер за цей місяць':'Гість або номер за цей тиждень'}
        value={query} onChange={e=>setQuery(e.target.value)} autoComplete="off" maxLength={100}/>
    </label>
    {term&&<div className={css.matches}>
      {!matches.length&&<p role="status">У цьому періоді збігів немає.</p>}
      {matches.map(e=><button type="button" key={(e.origin||'internal')+e.id} onClick={()=>{setQuery('');onPick(e);}}>
        <span><strong>{roomTitle(e)} · {e.guests.join(' + ')}</strong><small>{dateLabel(e.check_in)} → {dateLabel(e.check_out)}</small></span>
        <span>{canEdit&&!e.origin?'Редагувати':'Відкрити'} ›</span>
      </button>)}
    </div>}
  </div>;
}

export function OpsBoard({displayName,canEdit,journalMode=false,embedded=false,workspace=false,initialHotel,initialDay,initialRoom,initialNew,onContextChange,onChat}:BoardProps) {
  const calendarApi=journalMode?'/api/reservations/calendar':'/api/ops';
  const actor=useMemo<BoardIdentity>(()=>({displayName,role:canEdit?'editor':'viewer'}),[displayName,canEdit]);
  const [locked,setLocked]=useState(false);
  const [problem,setProblem]=useState<'stale'|'unknown'|null>(null);
  const showChatTools=canEdit&&!embedded&&!workspace;
  const today=todayKyiv();
  const initialDate=initialDay&&isCalendarDay(initialDay)?initialDay:today;
  const [hotel,setHotel]=useState<Hotel>(initialHotel||'manor'),[month,setMonth]=useState(initialDate.slice(0,7));
  const [activeDay,setActiveDay]=useState(initialDate);
  const [compact,setCompact]=useState(!workspace);
  const weekly=workspace&&!compact;
  const week=weekly?weekDays(activeDay):[];
  const months=weekly?Array.from(new Set(week.map(day=>day.slice(0,7)))).join(','):month;
  const [loaded,setLoaded]=useState<{key:string;calendar:Calendar}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
  const [selected,setSelected]=useState<Selection|null>(null),[draft,setDraft]=useState<Draft|null>(null),[formError,setFormError]=useState(''),[saving,setSaving]=useState(false);
  const [aiOpen,setAiOpen]=useState(false),[prompt,setPrompt]=useState(''),[messages,setMessages]=useState<Message[]>([]),[aiBusy,setAiBusy]=useState(false);
  const history=useRef<string[]>([]);
  const [bulk,setBulk]=useState<BulkDraft|null>(null),[photo,setPhoto]=useState(''),[photoBusy,setPhotoBusy]=useState(false),[batchMode,setBatchMode]=useState(false);
  const [dismissedTip,setDismissedTip]=useState<string[]>([]);
  const [editingGuests,setEditingGuests]=useState('');
  const [signingOut,setSigningOut]=useState(false),[signOutError,setSignOutError]=useState('');
  const dialog=useRef<HTMLDialogElement>(null), messagesPanel=useRef<HTMLDivElement>(null), monthGrid=useRef<HTMLDivElement>(null), epoch=useRef(0);

  const lock=()=>{epoch.current++;setLocked(true);};
  const loadKey=`${calendarApi}:${hotel}:${months}:${reload}`;
  const data=loaded?.key===loadKey?loaded.calendar:null;
  const deepLink=useRef(workspace&&initialRoom?{room:initialRoom,date:initialDate,hotel}:null);
  const sync=useRef(onContextChange);
  useEffect(()=>{sync.current=onContextChange;},[onContextChange]);
  useEffect(()=>{if(workspace)sync.current?.(hotel,activeDay);},[hotel,activeDay,workspace]);
  useEffect(()=>{
    const c=new AbortController();
    setLoaded(null);setError('');
    readMonths(calendarApi,hotel,months,actor,c.signal).then(calendar=>{
      if(!c.signal.aborted)setLoaded({key:loadKey,calendar});
    }).catch(e=>{
      if(c.signal.aborted)return;
      if(e instanceof BoardError&&e.expired){lock();return;}
      setError(e instanceof Error?e.message:'Не вдалося завантажити шахматку.');
    });
    return()=>c.abort();
  },[hotel,months,loadKey,calendarApi,actor]);

  useEffect(()=>{
    const target=deepLink.current;
    if(!data||!target)return;
    deepLink.current=null;
    if(target.hotel!==hotel||target.date!==activeDay)return;
    if(data.rooms.some(r=>r.number===target.room))setSelected({room:target.room,date:target.date});
    else setNotice('Цього номера немає у вибраному готелі.');
  },[data,hotel,activeDay]);

  useEffect(()=>{
    if((selected||draft) && !dialog.current?.open) dialog.current?.showModal();
    if(!selected&&!draft && dialog.current?.open) dialog.current?.close();
  },[selected,draft]);

  useEffect(()=>{
    if(aiOpen&&messagesPanel.current)messagesPanel.current.scrollTop=messagesPanel.current.scrollHeight;
  },[aiOpen,messages,aiBusy]);

  useEffect(()=>{
    if(compact&&monthGrid.current)monthGrid.current.scrollLeft=0;
  },[compact]);

  const roomDate=selected||{room:data?.rooms[0]?.number||0,date:activeDay};
  const selectedRoom=data?.rooms.find(r=>r.number===selected?.room);
  const days:string[]=weekly?week:[];
  if(!weekly)for(let d=`${month}-01`;d<`${moveMonth(month,1)}-01`;d=addDays(d,1)) days.push(d);
  const entriesByRoom=useMemo(()=>{
    const index=new Map<number,Entry[]>();
    for(const entry of data?.entries||[]){
      const entries=index.get(entry.room);
      if(entries)entries.push(entry);else index.set(entry.room,[entry]);
    }
    return index;
  },[data]);
  const at=(room:number,date:string)=>entriesByRoom.get(room)?.filter(e=>e.check_in<=date&&e.check_out>date)||[];
  const setFrom=(change:Change,source:Draft['source']='manual',before?:PlanLine['before'])=>{
    if(!canEdit)return;
    epoch.current++;setProblem(null);
    const prior=change.id&&data?.entries.find(e=>e.id===change.id&&!e.origin);
    setDraft({change,id:crypto.randomUUID(),hotel,source,before:prior?
      {room:prior.room,checkIn:prior.check_in,checkOut:prior.check_out,guests:prior.guests}:before});setEditingGuests((change.guests||[]).join('\n'));setFormError('');
  };
  const start=(action:'book'|'close'|'open',target=roomDate)=>setFrom({action,room:target.room,check_in:target.date,check_out:addDays(target.date,1),guests:[],sharing:'private',note:''});
  const newBooking=()=>{
    const first=data?.rooms.find(r=>at(r.number,activeDay).length===0);
    setSelected(null);start('book',{room:first?.number||0,date:activeDay});
  };
  const quickAdd=useRef(Boolean(workspace&&canEdit&&initialNew));
  useEffect(()=>{
    if(!quickAdd.current||!data)return;
    quickAdd.current=false;
    if(initialDate===activeDay&&hotel===initialHotel)newBooking();
  },[data,activeDay,hotel]);
  const pickRoom=(room:number,date:string)=>{if(date!==activeDay)history.current=[];epoch.current++;setDraft(null);setActiveDay(date);if(weekly)setMonth(date.slice(0,7));setSelected({room,date});};
  const edit=(entry:Entry)=>setFrom({action:'edit',id:entry.id,version:entry.version,room:entry.room,check_in:entry.check_in,check_out:entry.check_out,guests:entry.guests,sharing:entry.sharing,note:entry.note});
  const openBatch=()=>{epoch.current++;setBulk({lines:[],issues:[]});};
  const clear=()=>{if(draft?.source==='ai')history.current=[];setSelected(null);setDraft(null);setFormError('');setProblem(null);setEditingGuests('');};
  const resetChat=()=>{setMessages([]);setPrompt('');history.current=[];setPhoto('');setBatchMode(false);};
  const changeDay=(v:string)=>{
    if(!isCalendarDay(v))return;
    const nextMonth=v.slice(0,7);
    if(v!==activeDay){epoch.current++;history.current=[];}
    if(nextMonth!==month){setMonth(nextMonth);setNotice('');resetChat();}
    setActiveDay(v);clear();
  };
  const changeMonth=(v:string)=>{if(monthValid(v)&&v!==month)changeDay(today.startsWith(v)?today:`${v}-01`);};
  const changeHotel=(v:Hotel)=>{if(v!==hotel){epoch.current++;setHotel(v);setNotice('');resetChat();clear();}};
  const patch=(v:Partial<Change>)=>{
    setFormError('');
    setDraft(cur=>cur?{...cur,change:{...cur.change,...v},id:crypto.randomUUID()}:cur);
  };
  const tipKey=`${hotel}:${month}`;
  const todayArrivals=data?.entries.filter(e=>e.kind==='booking'&&e.check_in===today).length||0;
  const arrivalLabel={one:'заїзд',few:'заїзди',many:'заїздів',other:'заїзду',zero:'заїздів',two:'заїзди'}[arrivalsNoun.select(todayArrivals)];
  const tip=todayArrivals?{
    title:'Заїзди сьогодні',text:`На сьогодні заплановано ${todayArrivals} ${arrivalLabel}.`,
    question:'У яких номерах і будиночках заплановані заїзди сьогодні? Не вказуй імен гостей.'
  }:{
    title:'Швидка перевірка зайнятості',text:'AI може показати вільні номери й будиночки на потрібні дати.',
    question:'Які номери й будиночки вільні у вибраному місяці?'
  };
  const dismissTip=()=>setDismissedTip(keys=>[...keys,tipKey]);
  const openTip=()=>{dismissTip();setPrompt(tip.question);setAiOpen(true);};
  const showTip=showChatTools&&data?.aiEnabled&&!aiOpen&&!selected&&!draft&&!dismissedTip.includes(tipKey);

  const draftEntry=draft?.change.id?data?.entries.find(e=>!e.origin&&e.id===draft.change.id):undefined;
  const stale=problem==='stale'||Boolean(draftEntry&&draftEntry.version!==draft?.change.version);
  const labelRoom=(room:number)=>roomLabel(data?.rooms.find(r=>r.number===room)||{number:room});
  const resume=async()=>{
    const calendar=await readMonths(calendarApi,hotel,months,actor);
    if(!sameSession(actor,calendar.session))throw new BoardError('Сеанс не підтверджено.',401);
    const changed=draftEntry&&!calendar.entries.some(e=>!e.origin&&e.id===draftEntry.id&&e.version===draftEntry.version);
    if(changed)setProblem('stale');
    setLoaded({key:loadKey,calendar});setError('');setLocked(false);
    if(draft)setFormError(changed||stale?'':'Сеанс відновлено. Перевірте чернетку і підтвердьте дію.');
    else setNotice('Сеанс відновлено. Календар оновлено.');
  };
  async function reviewLatest(){
    if(saving||locked||!draft)return;
    setSaving(true);setFormError('');
    try{
      const calendar=await readMonths(calendarApi,hotel,months,actor);
      const latest=calendar.entries.find(e=>e.id===draft.change.id&&!e.origin&&e.kind==='booking');
      setLoaded({key:loadKey,calendar});
      clear();
      if(stale&&latest){
        setSelected({room:latest.room,date:latest.check_in<=activeDay&&latest.check_out>activeDay?activeDay:latest.check_in});
        setNotice('Відкрито поточне бронювання. Перевірте дані перед редагуванням.');
      }else setNotice(stale?'Запису вже немає в цьому календарі. Перевірте інший місяць або журнал.':'Календар оновлено. Перевірте результат перед наступною дією.');
    }catch(e){
      if(e instanceof BoardError&&e.expired)lock();
      else setFormError(e instanceof Error?e.message:'Не вдалося оновити календар.');
    }finally{setSaving(false);}
  }

  async function save(e:FormEvent) {
    e.preventDefault();if(!canEdit||!draft||saving||locked||stale)return;
    const check=normalizeChange({...draft.change,guests:editingGuests.split(/\n+/).map(s=>s.trim()).filter(Boolean)});
    if(!check){setFormError('Перевірте номер, дати й список гостей. Дата виїзду має бути після заїзду.');return;}
    setSaving(true);setFormError('');
    try {
      await boardRequest(calendarApi,{actor,saving:true,timeout:25000,body:{hotel:draft.hotel,requestId:draft.id,change:check}});
      clear();history.current=[];setNotice(check.action==='cancel'?'Бронювання скасовано.':'Зміну збережено.');
      if(check.check_in&&check.check_out&&(activeDay<check.check_in||activeDay>=check.check_out)){
        setActiveDay(check.check_in);
        if(check.check_in.slice(0,7)!==month){epoch.current++;setMonth(check.check_in.slice(0,7));resetChat();}
      }
      setReload(v=>v+1);
    } catch(e){
      if(e instanceof BoardError){
        if(e.expired){lock();return;}
        if(e.code==='OPS_STALE'){setProblem('stale');return;}
        if(e.code==='UNKNOWN_SAVE')setProblem('unknown');
      }
      setFormError(e instanceof Error?e.message:'Не вдалося зберегти зміну.');
    }finally{setSaving(false);}
  }

  async function ask(e:FormEvent) {
    e.preventDefault();const q=prompt.trim();if(!canEdit||(!q&&!photo)||aiBusy||photoBusy||bulk||locked)return;
    const compound=Boolean(photo)||batchMode||isBatchPrompt(q);
    const stamp=epoch.current;setPrompt('');setAiBusy(true);setMessages(old=>[...old,{text:[photo?'Додано фото списку':'',q].filter(Boolean).join('\n'),side:'you'}]);
    try{
      const j=await boardRequest<Reply>(`${calendarApi}/${compound?'plan':'ai'}`,{
        actor,timeout:50000,body:{hotel,month,day:activeDay,prompt:q,history:history.current,photo:photo||undefined},
      });
      if(stamp!==epoch.current)return;
      const clarification=j.scope==='clarify'||Boolean(j.issues?.length);
      setPhoto('');setBatchMode(compound&&j.scope!=='outside'&&clarification&&!j.lines?.length);
      history.current=j.scope!=='outside'&&(!compound||clarification)?nextHistory(j.usedHistory===false?[]:history.current,q):[];
      setMessages(old=>[...old,{text:j.lines?.length||!j.issues?.length?j.message:[j.message,...j.issues].join('\n'),side:'ai'}]);
      if(j.lines?.length){clear();setBulk({lines:j.lines,issues:j.issues||[]});}
      else if(j.proposal){setSelected(null);setFrom(j.proposal,'ai',j.review?.before);}
    }catch(e){
      if(stamp!==epoch.current)return;
      if(e instanceof BoardError&&e.expired){
        setMessages(old=>old.slice(0,-1));setPrompt(q);lock();return;
      }
      setMessages(old=>[...old,{text:e instanceof Error?e.message:'Не вдалося отримати відповідь.',side:'ai'}]);
    }finally {setAiBusy(false);}
  }

  async function attach(file?:File) {
    if(!file)return;
    const stamp=epoch.current;setPhotoBusy(true);
    try{const image=await bookingPhoto(file);if(stamp===epoch.current)setPhoto(image);}
    catch(e){if(stamp===epoch.current)setMessages(old=>[...old,{text:e instanceof Error?e.message:'Не вдалося відкрити фото.',side:'ai'}]);}
    finally{setPhotoBusy(false);}
  }

  async function signOut() {
    if(signingOut)return;
    setSigningOut(true);setSignOutError('');
    try {
      await boardRequest('/api/ops/access',{body:{action:'logout'}});
      window.location.reload();
    }catch{setSignOutError('Не вдалося вийти. Спробуйте ще раз.');setSigningOut(false);}
  }

  // A manual edit or a chat keystroke must not rebuild every cell of the month.
  const grid=useMemo(()=>data&&(
        <>
        <MobileRoomList day={activeDay} data={data} onPick={room=>pickRoom(room,activeDay)}/>
        <div ref={monthGrid} className={`${css.scroll} ${compact?css.compactScroll:''}`} tabIndex={0} aria-label={weekly?'Бронювання на тиждень':compact?'Місячна таблиця бронювань, компактний режим':'Таблиця бронювань, гортайте горизонтально'}>
          <table className={`${css.grid} ${compact?css.compactGrid:weekly?css.weekGrid:''}`}>
            <thead><tr><th scope="col" className={css.room}>Номер / тип</th>{days.map(d=>{
              const dow=new Date(d+'T00:00:00Z').getUTCDay();
              return <th key={d} scope="col" data-active={workspace&&d===activeDay||undefined} className={d===today?css.today:dow===0||dow===6?css.weekend:''}><span>{dowFmt.format(new Date(d+'T00:00:00Z'))}</span><strong>{d.slice(-2)}</strong></th>;
            })}</tr></thead>
            <tbody>{data.rooms.map(r=><tr key={r.number}><th scope="row" className={css.room} title={`${roomLabel(r)} · ${roomLayout(r)} · до ${r.capacity}`}><strong>{r.display_name||r.number}</strong><small>{roomLayout(r)} · до {r.capacity}</small></th>{days.map(d=>{
              const items=at(r.number,d),occupied=items.some(i=>i.kind==='booking'), closed=items.some(i=>i.kind==='closed');
              const names=items.filter(i=>!occupied||i.kind==='booking').flatMap(i=>i.kind==='closed'?['Закрито']:i.guests);
              const withNote=workspace&&items.some(i=>!i.origin&&i.note?.trim());
              const label=`${roomLabel(r)}, ${dateLabel(d)}: ${names.join(', ')||'вільно'}${withNote?' · Є примітка':''}`;
              return <td key={d}><button className={`${css.day} ${occupied?css.booked:closed?css.closed:''}`} onClick={()=>pickRoom(r.number,d)} data-note={withNote||undefined} aria-label={label} title={compact||weekly?label:undefined}>
                {workspace&&compact&&names.length?<span aria-hidden="true">{occupied?items.some(i=>i.origin)?'●':names.length:'×'}</span>:
                  weekly&&names.length?names.map((n,i)=><span key={i}>{n==='Веб-бронювання'?'Онлайн':n.trim().split(/\s/u)[0]}</span>):
                  compact&&names.length?<span className={css.compactMark} aria-hidden="true"><span>{occupied?names[0].trim().split(/\s/u)[0]:'Закр.'}</span></span>:
                  names.length?names.map((n,i)=><span key={`${i}-${n}`}>{i>0&&n!=='Закрито'?'+ ':''}{n}</span>):canEdit&&<span className={css.empty}>+</span>}
              </button></td>;
            })}</tr>)}</tbody>
          </table>
        </div></>
  ),[data,month,activeDay,weekly,compact,workspace,today,canEdit]);

  const Wrapper=workspace?'div':'main';
  const nextPage=weekly?addDays(week[week.length-1],1):`${moveMonth(month,1)}-01`;
  const previousPage=weekly?addDays(week[0],-1):`${moveMonth(month,-1)}-01`;
  const page=(direction:number)=>{
    if(!weekly){changeMonth(moveMonth(month,direction));return;}
    const next=addDays(activeDay,direction*7);
    changeDay(isCalendarDay(next)?next:direction<0?previousPage:nextPage);
  };

  return <Wrapper data-locked={locked||undefined} className={`${css.shell} ${compact?css.compactChrome:''} ${embedded||workspace?css.embedded:''} ${workspace?css.desk:''}`}>
    {!embedded&&!workspace&&<header className={css.top}>
      <div className={css.brand}><div className={css.brandMark} aria-hidden="true"><i/><i/><i/><i/></div><div><p className={css.eyebrow}>Внутрішній календар</p><h1>{bookingBoardTitle}</h1></div></div>
      <div className={css.account}><span>{displayName}</span>{journalMode?<a className={css.ghost} href='/reservations'>До журналу</a>:<button className={css.ghost} onClick={signOut} disabled={signingOut}>Вийти</button>}</div>
    </header>}
    {signOutError&&<p className={css.error} role="alert">{signOutError}</p>}

    <div className={css.toolbar}>
      <nav className={css.tabs} aria-label="Готелі">
        {(['manor','opal'] as const).map(h=><button key={h} onClick={()=>changeHotel(h)} aria-pressed={h===hotel}>{hotelNames[h]}</button>)}
      </nav>
      {showTip&&compact&&<aside className={css.inlineTip} aria-label="Порада AI">
        <button type="button" className={css.tipQuestion} title={tip.text} onClick={openTip}><SparkIcon/><span>{tip.title}</span></button>
        <button type="button" className={css.iconButton} aria-label="Приховати пораду" onClick={dismissTip}>×</button>
      </aside>}
      {canEdit?<div className={`${css.actions} ${css.desktopActions}`}>
        {showChatTools&&<>
          <button className={css.secondary} onClick={()=>{dismissTip();setAiOpen(s=>!s);}} aria-expanded={aiOpen} aria-controls="ops-ai-chat"><SparkIcon/>AI-чат</button>
          <button className={css.secondary} disabled={!data} onClick={openBatch}>Групове бронювання</button>
        </>}
        <button className={css.primary} disabled={!data} onClick={newBooking}>+ Бронювання</button>
      </div>:<p className={css.info}>Лише перегляд</p>}
    </div>

    {showChatTools&&<nav className={css.mobileSections} aria-label="Розділи бронювань">
      <button aria-controls="ops-calendar" aria-pressed={!aiOpen} onClick={()=>setAiOpen(false)}>Календар</button>
      <button aria-controls="ops-ai-chat" aria-pressed={aiOpen} onClick={()=>{dismissTip();setAiOpen(true);}}><SparkIcon/>AI-чат</button>
      <button disabled={!data} onClick={openBatch}>Групове</button>
    </nav>}

    {showTip&&<aside className={`${css.tip} ${compact?css.hideCompactTip:''}`} aria-label="Порада AI">
        <div className={css.tipHeader}><span className={css.spark}><SparkIcon/></span><span>Порада AI</span><button type="button" className={css.iconButton} aria-label="Приховати пораду" onClick={dismissTip}>×</button></div>
        <strong>{tip.title}</strong>
        <p>{tip.text}</p>
        <button type="button" className={css.secondary} onClick={openTip}>Запитати в чаті <span aria-hidden="true">↗</span></button>
      </aside>}

    {notice&&<p className={`${css.ok} ${css.boardNotice}`} role="status">{notice}</p>}
    <div className={`${css.workspace} ${showChatTools&&aiOpen?css.withAi:''}`}>
      <section className={`${css.board} ${compact?css.compactBoard:''}`} id="ops-calendar" aria-label="Календар бронювань">
        <div className={css.boardHeader}>
          {workspace?<div className={css.deskDates}>
            <div className={css.deskRange}>
              <button className={css.iconButton} aria-label={weekly?'Попередній тиждень':'Попередній місяць'} onClick={()=>page(-1)} disabled={!isCalendarDay(previousPage)}>‹</button>
              <h2>{weekly?weekLabel(days):calendarLabel(month)}</h2>
              <button className={css.iconButton} aria-label={weekly?'Наступний тиждень':'Наступний місяць'} onClick={()=>page(1)} disabled={!isCalendarDay(nextPage)}>›</button>
            </div>
            <div className={css.month}>
              <input type="date" aria-label="Обрана дата" min="2020-01-01" max="2099-12-31" value={activeDay} onChange={e=>changeDay(e.target.value)}/>
              <button className={css.ghost} onClick={()=>changeDay(today)}>Сьогодні</button>
            </div>
            <div className={css.density} role="group" aria-label="Період календаря">
              <button type="button" aria-pressed={weekly} onClick={()=>setCompact(false)}>Тиждень</button>
              <button type="button" aria-pressed={compact} onClick={()=>setCompact(true)}>Місяць</button>
            </div>
          </div>:<>
          <div><p className={css.eyebrow}>Календар</p><h2>{calendarLabel(month)}</h2></div>
          <div className={css.boardTools}>
            <div className={css.density} role="group" aria-label="Розмір календаря">
              <button type="button" aria-pressed={compact} onClick={()=>setCompact(true)}>Компактно</button>
              <button type="button" aria-pressed={!compact} onClick={()=>setCompact(false)}>Детально</button>
            </div>
            <div className={css.month}>
              <button className={css.secondary} aria-label="Попередній місяць" onClick={()=>changeMonth(moveMonth(month,-1))}>‹</button>
              <input type="month" aria-label="Місяць" value={month} min="2020-01" max="2099-12" onChange={e=>changeMonth(e.target.value)}/>
              <button className={css.secondary} aria-label="Наступний місяць" onClick={()=>changeMonth(moveMonth(month,1))}>›</button>
              <button className={css.ghost} onClick={()=>changeDay(today)}>Сьогодні</button>
            </div>
          </div>
          </>}
        </div>
        <MobileDayPicker day={activeDay} today={today} onDayChange={changeDay} canBook={canEdit&&Boolean(data)} onBook={newBooking}/>
        <div className={css.legend}><span><i/>Вільно</span><span><i className={css.dotBooked}/>Заброньовано</span><span><i className={css.dotClosed}/>Закрито</span><span className={css.hint}>{workspace?'Оберіть клітинку, щоб побачити деталі.':compact?'Натисніть на клітинку, щоб побачити деталі.':'День виїзду не займає ніч.'}</span></div>
        {error?<div className={css.feedback}><p role="alert">{error}</p><button className={css.secondary} onClick={()=>setReload(v=>v+1)}>Оновити</button></div>:!data?<p className={css.feedback} role="status">Завантажуємо шахматку…</p>:
        <>
          <FindBooking key={loadKey} data={data} from={days[0]} to={days[days.length-1]} canEdit={canEdit} onPick={entry=>{
            const firstNight=entry.check_in<days[0]?days[0]:entry.check_in;
            const date=entry.check_in<=activeDay&&activeDay<entry.check_out?activeDay:firstNight;
            pickRoom(entry.room,date);
            if(canEdit&&!entry.origin)edit(entry);
          }}/>
          {grid}
        </>}
      </section>

      {showChatTools&&aiOpen&&<aside className={css.ai} id="ops-ai-chat" aria-label="AI-чат">
        <div className={css.aiHeader}><div className={css.chatTitle}><span className={css.spark}><SparkIcon/></span><div><p className={css.eyebrow}>Помічник готелю</p><h2>AI-чат</h2></div></div><button className={css.iconButton} aria-label="Закрити чат" onClick={()=>setAiOpen(false)}>×</button></div>
        <p className={css.muted}>Тільки готелі, номери та бронювання. Пропозиції зберігаються лише після вашого підтвердження.</p>
        {data&&!data.aiEnabled&&<p className={css.info}>AI ще не підключено. Календар і ручне редагування доступні.</p>}
        {error&&<p className={css.info} role="status">{error}</p>}
        <div className={css.messages} ref={messagesPanel} aria-live="polite">
          {messages.length===0&&<div className={css.chatExamples}>
            <button className={css.example} onClick={()=>setPrompt('Які номери й будиночки вільні на найближчі вихідні?')}>Вільні на вихідні <span aria-hidden="true">↗</span></button>
            <button className={css.example} onClick={()=>setPrompt('Покажи заїзди й виїзди на сьогодні за номерами, без імен гостей.')}>Заїзди й виїзди <span aria-hidden="true">↗</span></button>
          </div>}
          {messages.map((m,i)=><p key={i} className={m.side==='you'?css.you:css.answer}>{withoutLongDashes(m.text)}</p>)}
          {aiBusy&&<p className={css.muted}>Готую відповідь…</p>}
        </div>
        <form className={`${css.form} ${css.chatForm}`} onSubmit={ask}>
          <div className={css.photoTools}>
            <label className={css.secondary}>Зробити фото<input aria-label="Зробити фото" type="file" accept="image/*" capture="environment" disabled={aiBusy||photoBusy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void attach(file);}}/></label>
            <label className={css.secondary}>Вибрати фото<input aria-label="Вибрати фото" type="file" accept="image/*" disabled={aiBusy||photoBusy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void attach(file);}}/></label>
            <button type="button" aria-pressed={batchMode} className={batchMode?css.primary:css.secondary} onClick={()=>setBatchMode(m=>!m)}>Режим списку</button>
          </div>
          {photo&&<div className={css.photoPreview}><img src={photo} alt="Фото списку бронювань"/><button type="button" className={css.ghost} onClick={()=>setPhoto('')} disabled={aiBusy}>Прибрати фото</button></div>}
          <label>Повідомлення<textarea value={prompt} maxLength={6000} rows={3} readOnly={aiBusy} onChange={e=>setPrompt(e.target.value)} placeholder="Напр., пересели Гостя А в 23, Гостя Б в 24…"/></label>
          <button className={css.primary} disabled={!data?.aiEnabled||aiBusy||photoBusy||(!photo&&!prompt.trim())}>{photoBusy?'Готую фото…':'Надіслати'}</button>
        </form>
      </aside>}
    </div>

    <dialog ref={dialog} className={css.dialog} aria-labelledby="ops-dialog-title" onCancel={e=>{if(saving){e.preventDefault();return;}clear();}}>
      <div className={css.dialogBody}>
        <div className={css.aiHeader}><div>{draft?.source==='ai'&&<p className={css.eyebrow}>Пропозиція AI</p>}<h2 id="ops-dialog-title">{draft?actionLabel[draft.change.action]:selected?`${roomLabel(selectedRoom||{number:selected.room})} · ${dateLabel(selected.date)}`:''}</h2></div><button className={css.iconButton} disabled={saving} onClick={clear} aria-label="Закрити">×</button></div>
        {canEdit&&draft?<form className={css.form} onSubmit={save}>
          {draft.before&&<div className={css.before}>
            <strong>{labelRoom(draft.before.room)} · {draft.before.guests.join(' + ')}</strong>
            <span>{dateLabel(draft.before.checkIn)} → {dateLabel(draft.before.checkOut)}</span>
          </div>}
          <fieldset className={`${css.form} ${css.editFields}`} disabled={saving||stale||problem==='unknown'}>
          {draft.change.action==='cancel'?<p>Звільнити дати цього бронювання? Запис про скасування залишиться в журналі.</p>:<>
            <label>Номер або будиночок<select value={draft.change.room||''} onChange={e=>patch({room:Number(e.target.value)})} required>
              <option value="" disabled>Оберіть номер або будиночок</option>{data?.rooms.map(r=>{
                const {check_in,check_out,id,action}=draft.change;
                const clashes=(action==='edit'||action==='book')&&check_in&&check_out&&check_in<check_out
                  ?entriesByRoom.get(r.number)?.filter(e=>e.id!==id&&e.check_in<check_out&&e.check_out>check_in):null;
                return <option key={r.number} value={r.number}>{roomLabel(r)}{clashes?.length?clashes.some(e=>e.kind==='booking')?' · є гості':' · закрито':''} · {roomLayout(r)} · до {r.capacity}</option>;
              })}
            </select></label>
            <div className={css.fields}>
              <label>{draft.change.action==='book'||draft.change.action==='edit'?'Заїзд':'З'}<input type="date" min="2020-01-01" max="2099-12-31" value={draft.change.check_in||''} onChange={e=>{
                const check_in=e.target.value;
                const resetEnd=draft.change.action==='book'&&isCalendarDay(check_in)&&check_in>=(draft.change.check_out||'');
                patch(resetEnd?{check_in,check_out:addDays(check_in,1)}:{check_in});
              }} required /></label>
              <label>{draft.change.action==='book'||draft.change.action==='edit'?'Виїзд':'До (не включно)'}<input type="date" min={draft.change.check_in&&isCalendarDay(draft.change.check_in)?addDays(draft.change.check_in,1):undefined} max="2100-01-01" value={draft.change.check_out||''} onChange={e=>patch({check_out:e.target.value})} required /></label>
            </div>
            {(draft.change.action==='book'||draft.change.action==='edit')&&<>
              <label>Гості, по одному на рядок<textarea value={editingGuests} rows={3} onChange={e=>{setEditingGuests(e.target.value);patch({});}} required /></label>
              <label>Підселення<select value={draft.change.sharing||'private'} onChange={e=>patch({sharing:e.target.value as Sharing})}>{Object.entries(sharingLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
              <label className={css.checkbox}><input type="checkbox" checked={!!draft.change.reopen} onChange={e=>patch({reopen:e.target.checked})}/> Відкрити внутрішнє закриття лише на ці ночі</label>
            </>}
            {draft.change.action!=='open'&&<label>Примітка<textarea maxLength={1000} value={draft.change.note||''} onChange={e=>patch({note:e.target.value})} rows={2}/></label>}
          </>}
          </fieldset>
          {stale&&<p className={css.error} role="alert">Бронювання вже змінили або скасували. Відкрийте актуальний запис, щоб перевірити зміни. Ця чернетка закриється.</p>}
          {formError&&<p className={css.error} role="alert">{formError}</p>}
          <div className={css.actions}>
            {stale||problem==='unknown'?<button type="button" className={css.secondary} disabled={saving} onClick={reviewLatest}>{saving?'Перевіряємо…':stale?'Оновити запис':'Закрити й перевірити календар'}</button>:
              <button type="button" className={css.secondary} disabled={saving} onClick={()=>{if(selected){setDraft(null);setFormError('');}else clear();}}>{selected?'Назад':'Закрити'}</button>}
            {!stale&&<button className={css.primary} disabled={saving}>{saving?'Зберігаємо…':problem==='unknown'?'Повторити той самий запит':draft.change.action==='cancel'?'Підтвердити скасування':'Зберегти зміни'}</button>}
          </div>
        </form>:selected&&<>
          {at(selected.room,selected.date).length===0&&<p className={css.muted}>Номер вільний на цю ніч.</p>}
          {at(selected.room,selected.date).map(e=><div key={e.id} className={css.entry}>
            <strong>{e.kind==='closed'?'Закрито':e.guests.join(' + ')}</strong><span>З {dateLabel(e.check_in)} до {dateLabel(e.check_out)}</span>
            {e.note&&<p>{withoutLongDashes(e.note)}</p>}
            {canEdit&&!e.origin&&e.kind==='booking'&&<div className={css.actions}><button className={css.secondary} onClick={()=>edit(e)}>Редагувати</button><button className={css.ghost} onClick={()=>setFrom({action:'cancel',id:e.id,version:e.version})}>Скасувати</button></div>}
            {canEdit&&!e.origin&&e.kind==='closed'&&<button className={css.secondary} onClick={()=>start('open')}>Відкрити дати</button>}
          </div>)}
          {canEdit&&<div className={css.actions}><button className={css.primary} onClick={()=>start('book')}>Додати бронювання</button><button className={css.secondary} onClick={()=>start('close')}>Закрити дати</button>
            {workspace&&onChat&&<button type="button" className={css.ghost} onClick={()=>{clear();onChat();}}>AI-чат ↗</button>}
          </div>}
        </>}
      </div>
    </dialog>
    {showChatTools&&data&&bulk&&<OpsBatch actor={actor} onExpired={lock} draft={bulk} hotel={hotel} day={activeDay} data={data} api={calendarApi} onClose={()=>{history.current=[];setBulk(null);}} onSaved={count=>{history.current=[];setBulk(null);setReload(v=>v+1);setNotice(`Збережено змін: ${count}.`);}}/>}
    {locked&&<ResumeBoard actor={actor} journalMode={journalMode} embedded={embedded} resume={resume}/>}
  </Wrapper>;
}
