'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { actionLabel, addDays, bookingBoardTitle, hotelNames, monthValid, moveMonth, normalizeChange, roomLabel, roomLayout, sharingLabel, todayKyiv, withoutLongDashes, type Calendar, type Change, type Entry, type Hotel, type Sharing } from '@/lib/ops/types';
import { isCalendarDay, MobileDayPicker, MobileRoomList } from './ops-mobile-calendar';
import OpsBatch, { bookingPhoto, type BulkDraft } from './ops-batch';
import { isBatchPrompt } from '@/lib/ops/batch';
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
      const res=await fetch('/api/ops/access',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'unlock',firstName,lastName,pin})});
      if(!res.ok){
        setError((await res.json()).error||'Не вдалося увійти.');setPin('');return;
      }
      window.location.reload();
    } catch {setError('Не вдалося з’єднатися. Спробуйте ще раз.');}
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
type Draft={change:Change; id:string; hotel:Hotel; source:'manual'|'ai'};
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

async function readMonths(api:string,hotel:Hotel,months:string,signal:AbortSignal):Promise<Calendar> {
  // A Sunday-to-Saturday week can span two calendar months. Never render a
  // partially loaded week as available, or count a single stay twice.
  const calendars=await Promise.all(months.split(',').map(async m=>{
    const r=await fetch(`${api}?hotel=${hotel}&month=${m}`,{signal,cache:'no-store'});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||'Не вдалося завантажити шахматку.');
    return j as Calendar;
  }));
  if(calendars.length===1)return calendars[0];
  const entries=new Map<string,Entry>();
  for(const calendar of calendars)for(const e of calendar.entries)entries.set(`${e.origin||'internal'}:${e.id}`,e);
  return {...calendars[0],entries:Array.from(entries.values())};
}

export function OpsBoard({displayName,canEdit,journalMode=false,embedded=false,workspace=false,initialHotel,initialDay,initialRoom,initialNew,onContextChange,onChat}:BoardProps) {
  const calendarApi=journalMode?'/api/reservations/calendar':'/api/ops';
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
  const [previousHotelPrompt,setPreviousHotelPrompt]=useState('');
  const [bulk,setBulk]=useState<BulkDraft|null>(null),[photo,setPhoto]=useState(''),[photoBusy,setPhotoBusy]=useState(false),[batchMode,setBatchMode]=useState(false);
  const [dismissedTip,setDismissedTip]=useState<string[]>([]);
  const [editingGuests,setEditingGuests]=useState('');
  const [signingOut,setSigningOut]=useState(false),[signOutError,setSignOutError]=useState('');
  const dialog=useRef<HTMLDialogElement>(null), messagesPanel=useRef<HTMLDivElement>(null), monthGrid=useRef<HTMLDivElement>(null), epoch=useRef(0);

  const loadKey=`${calendarApi}:${hotel}:${months}:${reload}`;
  const data=loaded?.key===loadKey?loaded.calendar:null;
  const deepLink=useRef(workspace&&initialRoom?{room:initialRoom,date:initialDate,hotel}:null);
  const sync=useRef(onContextChange);
  useEffect(()=>{sync.current=onContextChange;},[onContextChange]);
  useEffect(()=>{if(workspace)sync.current?.(hotel,activeDay);},[hotel,activeDay,workspace]);
  useEffect(()=>{
    const c=new AbortController();
    setLoaded(null);setError('');
    readMonths(calendarApi,hotel,months,c.signal).then(calendar=>{
      if(!c.signal.aborted)setLoaded({key:loadKey,calendar});
    }).catch(e=>{
      if(!c.signal.aborted)setError(e instanceof Error?e.message:'Не вдалося завантажити шахматку.');
    });
    return()=>c.abort();
  },[hotel,months,loadKey,calendarApi]);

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
  const at=(room:number,date:string)=>data?.entries.filter(e=>e.room===room&&e.check_in<=date&&e.check_out>date)||[];
  const setFrom=(change:Change,source:Draft['source']='manual')=>{
    if(!canEdit)return;
    setDraft({change,id:crypto.randomUUID(),hotel,source});setEditingGuests((change.guests||[]).join('\n'));setFormError('');
  };
  const start=(action:'book'|'close'|'open',target=roomDate)=>setFrom({action,room:target.room,check_in:target.date,check_out:addDays(target.date,1),guests:[],sharing:'private',note:''});
  const newBooking=()=>{
    const first=workspace?data?.rooms.find(r=>at(r.number,activeDay).length===0):data?.rooms[0];
    setSelected(null);start('book',{room:first?.number||0,date:activeDay});
  };
  const quickAdd=useRef(Boolean(workspace&&canEdit&&initialNew));
  useEffect(()=>{
    if(!quickAdd.current||!data)return;
    quickAdd.current=false;
    if(initialDate===activeDay&&hotel===initialHotel)newBooking();
  },[data,activeDay,hotel]);
  const pickRoom=(room:number,date:string)=>{setDraft(null);setActiveDay(date);if(weekly)setMonth(date.slice(0,7));setSelected({room,date});};
  const edit=(entry:Entry)=>setFrom({action:'edit',id:entry.id,version:entry.version,room:entry.room,check_in:entry.check_in,check_out:entry.check_out,guests:entry.guests,sharing:entry.sharing,note:entry.note});
  const clear=()=>{setSelected(null);setDraft(null);setFormError('');};
  const resetChat=()=>{setMessages([]);setPrompt('');setPreviousHotelPrompt('');setPhoto('');setBatchMode(false);};
  const changeDay=(v:string)=>{
    if(!isCalendarDay(v))return;
    const nextMonth=v.slice(0,7);
    if(nextMonth!==month){epoch.current++;setMonth(nextMonth);setNotice('');resetChat();}
    setActiveDay(v);clear();
  };
  const changeMonth=(v:string)=>{if(monthValid(v)&&v!==month)changeDay(today.startsWith(v)?today:`${v}-01`);};
  const changeHotel=(v:Hotel)=>{if(v!==hotel){epoch.current++;setHotel(v);setNotice('');resetChat();clear();}};
  const patch=(v:Partial<Change>)=>setDraft(cur=>cur?{...cur,change:{...cur.change,...v},id:crypto.randomUUID()}:cur);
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

  async function save(e:FormEvent) {
    e.preventDefault();if(!canEdit||!draft||saving)return;
    const check=normalizeChange({...draft.change,guests:editingGuests.split(/\n+/).map(s=>s.trim()).filter(Boolean)});
    if(!check){setFormError('Перевірте номер, дати й список гостей. Дата виїзду має бути після заїзду.');return;}
    setSaving(true);setFormError('');
    try {
      const r=await fetch(calendarApi,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hotel:draft.hotel,requestId:draft.id,change:check})});
      const j=await r.json();if(!r.ok)throw new Error(j.error);
      clear();setNotice('Зміну збережено.');
      if(check.check_in){
        setActiveDay(check.check_in);
        if(check.check_in.slice(0,7)!==month){epoch.current++;setMonth(check.check_in.slice(0,7));resetChat();}
      }
      setReload(v=>v+1);
    } catch(e){setFormError(e instanceof Error?e.message:'Не вдалося зберегти зміну.');}
    finally{setSaving(false);}
  }

  async function ask(e:FormEvent) {
    e.preventDefault();const q=prompt.trim();if(!canEdit||(!q&&!photo)||aiBusy||photoBusy||bulk)return;
    const previous=previousHotelPrompt||undefined;
    const compound=Boolean(photo)||batchMode||isBatchPrompt(q);
    const stamp=epoch.current;setPrompt('');setAiBusy(true);setMessages(old=>[...old,{text:[photo?'Додано фото списку':'',q].filter(Boolean).join('\n'),side:'you'}]);
    try{
      const r=await fetch(`${calendarApi}/${compound?'plan':'ai'}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hotel,month,day:activeDay,prompt:q,previous,photo:photo||undefined})});
      const j=await r.json();if(!r.ok)throw new Error(j.error);
      if(stamp!==epoch.current)return;
      setPhoto('');setBatchMode(false);
      setMessages(old=>[...old,{text:j.lines?.length||!j.issues?.length?j.message:[j.message,...j.issues].join('\n'),side:'ai'}]);
      if(j.lines?.length){clear();setBulk({lines:j.lines,issues:j.issues||[]});}
      if(j.scope==='hotel')setPreviousHotelPrompt(q);
      if(j.proposal){setSelected(null);setFrom(j.proposal,'ai');}
    }catch(e){if(stamp===epoch.current)setMessages(old=>[...old,{text:e instanceof Error?e.message:'Не вдалося отримати відповідь.',side:'ai'}]);}
    finally {setAiBusy(false);}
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
      const res=await fetch('/api/ops/access',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})});
      if(!res.ok)throw new Error('Не вдалося завершити сеанс.');
      window.location.reload();
    }catch{setSignOutError('Не вдалося вийти. Спробуйте ще раз.');setSigningOut(false);}
  }

  const Wrapper=workspace?'div':'main';
  const nextPage=weekly?addDays(week[week.length-1],1):`${moveMonth(month,1)}-01`;
  const previousPage=weekly?addDays(week[0],-1):`${moveMonth(month,-1)}-01`;
  const page=(direction:number)=>{
    if(!weekly){changeMonth(moveMonth(month,direction));return;}
    const next=addDays(activeDay,direction*7);
    changeDay(isCalendarDay(next)?next:direction<0?previousPage:nextPage);
  };

  return <Wrapper className={`${css.shell} ${compact?css.compactChrome:''} ${embedded||workspace?css.embedded:''} ${workspace?css.desk:''}`}>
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
          <button className={css.secondary} disabled={!data} onClick={()=>setBulk({lines:[],issues:[]})}>Групове бронювання</button>
        </>}
        <button className={css.primary} disabled={!data} onClick={newBooking}>+ Бронювання</button>
      </div>:<p className={css.info}>Лише перегляд</p>}
    </div>

    {showChatTools&&<nav className={css.mobileSections} aria-label="Розділи бронювань">
      <button aria-controls="ops-calendar" aria-pressed={!aiOpen} onClick={()=>setAiOpen(false)}>Календар</button>
      <button aria-controls="ops-ai-chat" aria-pressed={aiOpen} onClick={()=>{dismissTip();setAiOpen(true);}}><SparkIcon/>AI-чат</button>
      <button disabled={!data} onClick={()=>setBulk({lines:[],issues:[]})}>Групове</button>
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
        </div></>}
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
          <label>Повідомлення<textarea value={prompt} maxLength={6000} rows={3} onChange={e=>setPrompt(e.target.value)} placeholder="Напр., пересели Гостя А в 23, Гостя Б в 24…"/></label>
          <button className={css.primary} disabled={!data?.aiEnabled||aiBusy||photoBusy||(!photo&&!prompt.trim())}>{photoBusy?'Готую фото…':'Надіслати'}</button>
        </form>
      </aside>}
    </div>

    <dialog ref={dialog} className={css.dialog} aria-labelledby="ops-dialog-title" onCancel={e=>{if(saving){e.preventDefault();return;}clear();}}>
      <div className={css.dialogBody}>
        <div className={css.aiHeader}><div>{draft?.source==='ai'&&<p className={css.eyebrow}>Пропозиція AI</p>}<h2 id="ops-dialog-title">{draft?actionLabel[draft.change.action]:selected?`${roomLabel(selectedRoom||{number:selected.room})} · ${dateLabel(selected.date)}`:''}</h2></div><button className={css.iconButton} disabled={saving} onClick={clear} aria-label="Закрити">×</button></div>
        {canEdit&&draft?<form className={css.form} onSubmit={save}>
          {draft.change.action==='cancel'?<p>Звільнити дати цього бронювання? Запис про скасування залишиться в журналі.</p>:<>
            <label>Номер або будиночок<select value={draft.change.room||''} onChange={e=>patch({room:Number(e.target.value)})} required>
              <option value="" disabled>Оберіть номер або будиночок</option>{data?.rooms.map(r=><option key={r.number} value={r.number}>{roomLabel(r)} · {roomLayout(r)}</option>)}
            </select></label>
            <div className={css.fields}>
              <label>{draft.change.action==='book'||draft.change.action==='edit'?'Заїзд':'З'}<input type="date" value={draft.change.check_in||''} onChange={e=>patch({check_in:e.target.value})} required /></label>
              <label>{draft.change.action==='book'||draft.change.action==='edit'?'Виїзд':'До (не включно)'}<input type="date" value={draft.change.check_out||''} onChange={e=>patch({check_out:e.target.value})} required /></label>
            </div>
            {(draft.change.action==='book'||draft.change.action==='edit')&&<>
              <label>Гості, по одному на рядок<textarea value={editingGuests} rows={3} onChange={e=>{setEditingGuests(e.target.value);patch({});}} required /></label>
              <label>Підселення<select value={draft.change.sharing||'private'} onChange={e=>patch({sharing:e.target.value as Sharing})}>{Object.entries(sharingLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
              <label className={css.checkbox}><input type="checkbox" checked={!!draft.change.reopen} onChange={e=>patch({reopen:e.target.checked})}/> Відкрити внутрішнє закриття лише на ці ночі</label>
            </>}
            {draft.change.action!=='open'&&<label>Примітка<textarea maxLength={1000} value={draft.change.note||''} onChange={e=>patch({note:e.target.value})} rows={2}/></label>}
          </>}
          {formError&&<p className={css.error} role="alert">{formError}</p>}
          <div className={css.actions}><button type="button" className={css.secondary} disabled={saving} onClick={()=>setDraft(null)}>Назад</button><button className={css.primary} disabled={saving}>{saving?'Зберігаємо…':'Підтвердити'}</button></div>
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
    {showChatTools&&data&&bulk&&<OpsBatch draft={bulk} hotel={hotel} day={activeDay} data={data} api={calendarApi} onClose={()=>setBulk(null)} onSaved={count=>{setBulk(null);setReload(v=>v+1);setNotice(`Збережено змін: ${count}.`);}}/>}
  </Wrapper>;
}
