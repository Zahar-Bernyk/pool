'use client';

import {lazy, Suspense, useCallback, useEffect, useRef, useState} from 'react';
import {createClient} from '@/lib/supabase/client';
import {isHotel, isoDate, todayKyiv, type Hotel} from '@/lib/ops/types';
import {journalHost} from '@/lib/reservations/types';
import {Journal, type JournalStart} from '@/app/reservations/journal';
import {OpsBoard} from '@/app/ops-forclients/ops-board';
import {DeskChat, type ChatHistory} from './DeskChat';
import {Overview} from './Overview';
import {Icon} from './Icon';
import css from './desk.module.css';

const AdminDashboard=lazy(()=>import('../AdminDashboard'));
const captions={home:'Головна',journal:'Журнал',calendar:'Шахматка',chat:'AI-чат',pool:'Басейн',hotel:'Готель онлайн',vacancies:'Вакансії'};
const tools=['pool','hotel','vacancies'] as const;
const primary=['home','journal','calendar','chat'] as const;
type View=keyof typeof captions;
type Props={name:string;email:string;role:'superadmin'|'admin'|null;site:'admin'|'reservations';
  initialView?:string;initialHotel?:Hotel;initialDay?:string;aiEnabled:boolean};
type Context={hotel:Hotel;day:string;room?:number;create?:boolean};
const dateFormat=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'long',weekday:'long',timeZone:'Europe/Kyiv'});

export function WebDesk({name,email,role,site,initialView,initialDay,initialHotel,aiEnabled}:Props) {
  const edit=role==='superadmin', main=site==='admin';
  const sections=primary.filter(k=>edit||Boolean(role)&&(k==='home'||k==='calendar'));
  const fallback:View=role?(main?'home':edit?'journal':'calendar'):'pool';
  function allowed(value?:string|null):View {
    return sections.find(k=>k===value)||(main&&tools.find(k=>k===value))||fallback;
  }
  const [view,setView]=useState<View>(()=>allowed(initialView));
  const [context,setContext]=useState<Context>(()=>({hotel:initialHotel||'manor',day:initialDay||todayKyiv()}));
  const [start,setStart]=useState<JournalStart>({});
  const [today,setToday]=useState(todayKyiv);
  const [error,setError]=useState(false),[leaving,setLeaving]=useState(false);
  const chatHistory=useRef<ChatHistory|null>(null);
  const menu=useRef<HTMLDialogElement>(null);
  const [revision,refresh]=useState(0);
  const events=(main?'':'https://pidgoretskyymaietok.com')+'/admin-restaurant';
  const logout=async()=>{
    setLeaving(true);setError(false);
    try {
      if(main) {
        const {error}=await createClient().auth.signOut({scope:'local'});
        if(error)throw error;
      } else {
        const res=await fetch('/api/reservations/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})});
        if(!res.ok)throw Error();
      }
      chatHistory.current=null;
      location.replace(main?'/admin/login':'/reservations');
    } catch {setError(true);setLeaving(false);}
  };
  function go(next:View,ctx?:Context,open:JournalStart={}) {
    menu.current?.close();
    const v=allowed(next);
    if(v===view&&!ctx&&!open.create)return;
    const chosen=ctx||{hotel:context.hotel,day:context.day};
    const url=new URL(location.href);
    url.searchParams.set('view',v);
    url.searchParams.delete('hotel');url.searchParams.delete('day');
    if(v==='calendar'||v==='chat'){
      url.searchParams.set('hotel',chosen.hotel);url.searchParams.set('day',chosen.day);
    }
    history.pushState({},'',url);
    setContext(chosen);setView(v);setStart(open);
    window.scrollTo(0,0);
  }
  const sync=useCallback((hotel:Hotel,day:string)=>{
    setContext(prev=>prev.hotel===hotel&&prev.day===day?prev:{hotel,day});
    const url=new URL(location.href);
    if(url.searchParams.get('day')===day&&url.searchParams.get('hotel')===hotel)return;
    url.searchParams.set('day',day);url.searchParams.set('hotel',hotel);
    history.replaceState({},'',url);
  },[]);
  const calendar=(hotel:Hotel,day:string,room?:number,create?:boolean)=>go('calendar',{hotel,day,room,create});
  useEffect(()=>{
    function back(){
      menu.current?.close();
      const q=new URLSearchParams(location.search),hotel=q.get('hotel'),day=q.get('day');
      setContext({hotel:isHotel(hotel)?hotel:initialHotel||'manor',day:isoDate(day)?day:initialDay||todayKyiv()});
      setView(allowed(q.get('view')));setStart({});refresh(n=>n+1);
    }
    const timer=setInterval(()=>setToday(todayKyiv()),30000);
    window.addEventListener('popstate',back);
    return ()=>{clearInterval(timer);window.removeEventListener('popstate',back);};
  },[role,main,initialHotel,initialDay]);
  const tab=(key:View)=><button type="button" key={key} onClick={()=>go(key)} aria-current={key===view?'page':undefined}>
    <Icon name={key}/><span>{captions[key]}</span></button>;
  const navigation=(small:boolean)=><div className={css.navBody}>
    <div className={css.brand}><span aria-hidden="true"><svg width="25" height="25" viewBox="0 0 32 32" fill="none">
      <path d="M4 25V7h1.4L16 21 26.6 7H28v18" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"/>
    </svg></span><strong>PMaietok</strong>{small&&<button className={css.icon} aria-label="Закрити меню" onClick={()=>menu.current?.close()}><Icon name="close"/></button>}</div>
    <nav aria-label="Робочі розділи" className={css.nav}>
      {sections.map(tab)}
      {!role&&<a href={'https://'+journalHost}><Icon name="journal"/>Журнал і шахматка<Icon name="open" size={15}/></a>}
      <h2>Керування</h2>
      {tools.slice(0,2).map(k=>main?tab(k):<a key={k} href={'https://pidgoretskyymaietok.com/admin?view='+k}><Icon name={k}/>{captions[k]}<Icon name="open" size={15}/></a>)}
      <a href={events}><Icon name="events"/>Події<Icon name="open" size={15}/></a>
      {main&&tab('vacancies')}
    </nav>
    <div className={css.account}>
      <span><strong>{name===email?email.split('@')[0]:name}</strong><small>{edit?'Суперадміністратор':'Адміністратор'}</small></span>
      <button className={css.icon} type="button" title="Вийти" aria-label="Вийти" disabled={leaving} onClick={logout}><Icon name="leave" size={18}/></button>
    </div>
    {error&&<p role="alert">Не вдалося вийти. Спробуйте ще раз.</p>}
  </div>;
  return <div className={css.desk} data-tabs={Boolean(sections.length)}>
    <aside className={css.side}>{navigation(false)}</aside>
    <dialog ref={menu} aria-label="Меню" className={css.menu} onClick={e=>{if(e.target===menu.current)menu.current.close();}}>{navigation(true)}</dialog>
    <div className={css.frame}>
      <header className={css.header}>
        <button type="button" aria-label="Відкрити меню" className={css.icon} onClick={()=>menu.current?.showModal()}><Icon name="menu"/></button>
        <h1>{captions[view]}</h1>
        <span className={css.date}>{dateFormat.format(new Date(today+'T12:00:00Z'))} · Київ</span>
        {view==='home'&&edit?<button type="button" className={css.primary} aria-label="Додати запис" onClick={()=>go('journal',undefined,{create:true})}><Icon name="plus" size={18}/><span>Додати</span></button>:<span className={css.spacer}/>}
      </header>
      <div key={view+revision} className={css.content}>
        {view==='home'&&role&&<Overview canEdit={edit} aiEnabled={aiEnabled} onCalendar={calendar} onJournal={open=>go('journal',undefined,open)} events={events}/>}
        {view==='journal'&&edit&&<Journal name={name} aiEnabled={aiEnabled} start={start} onCalendar={calendar}/>}
        {view==='calendar'&&role&&<OpsBoard displayName={name} canEdit={edit} journalMode workspace initialHotel={context.hotel}
          initialDay={context.day} initialRoom={context.room} initialNew={context.create} onContextChange={sync} onChat={edit?()=>go('chat'):undefined}/>}
        {view==='chat'&&edit&&<DeskChat hotel={context.hotel} day={context.day} onCalendar={calendar} onContextChange={sync} aiEnabled={aiEnabled} historyRef={chatHistory}/>}
        {main&&(view==='pool'||view==='hotel'||view==='vacancies')&&<Suspense fallback={<p className={css.message} role="status">Завантажуємо…</p>}>
          <AdminDashboard section={view} email={email}/>
        </Suspense>}
      </div>
    </div>
    {!!sections.length&&<nav className={css.bottom} aria-label="Основні розділи">{sections.map(tab)}</nav>}
  </div>;
}
