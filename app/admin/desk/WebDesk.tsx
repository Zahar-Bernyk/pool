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
const PaymentReport=lazy(()=>import('./PaymentReport'));
const captions={home:'Головна',journal:'Журнал',calendar:'Шахматка',chat:'AI-чат',pool:'Басейн',hotel:'Готель онлайн',report:'Звіт',vacancies:'Вакансії'};
const tools=['pool','hotel','report','vacancies'] as const;
const primary=['home','journal','calendar','chat'] as const;
type View=keyof typeof captions;
type Props={name:string;email:string;role:'superadmin'|'admin'|null;site:'admin'|'reservations';
  initialView?:string;initialHotel?:Hotel;initialDay?:string;aiEnabled:boolean};
type Context={hotel:Hotel;day:string;room?:number;create?:boolean;checkout?:string};
type BoardRoute=Context&{key:number;routeID:number};
const dateFormat=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'long',weekday:'long',timeZone:'Europe/Kyiv'});

// All retained screens, pending requests and chat history belong to one staff session.
export function WebDesk(props:Props) {
  return <Workspace key={[props.site,props.role,props.email].join(':')} {...props}/>;
}

function Workspace({name,email,role,site,initialView,initialDay,initialHotel,aiEnabled}:Props) {
  const edit=role==='superadmin', main=site==='admin';
  const sections=primary.filter(k=>edit||Boolean(role)&&(k==='home'||k==='calendar'));
  const fallback:View=role?(main?'home':edit?'journal':'calendar'):'pool';
  function allowed(value?:string|null):View {
    return sections.find(k=>k===value)||(main&&tools.find(k=>k===value))||fallback;
  }
  const [view,setView]=useState<View>(()=>allowed(initialView));
  const [context,setContext]=useState<Context>(()=>({hotel:initialHotel||'manor',day:initialDay||todayKyiv()}));
  const [board,setBoard]=useState<BoardRoute>(()=>({...context,key:0,routeID:0}));
  const [journal,setJournal]=useState<{key:number;start?:JournalStart}>({key:0});
  const [mounted,mount]=useState<Partial<Record<View,boolean>>>(()=>({[view]:true}));
  const [today,setToday]=useState(todayKyiv);
  const [error,setError]=useState(false),[leaving,setLeaving]=useState(false);
  const scrollPositions=useRef<Partial<Record<View,number>>>({});
  const chatHistory=useRef<ChatHistory|null>(null);
  const menu=useRef<HTMLDialogElement>(null);
  const logoutChannel=useRef<BroadcastChannel|null>(null);
  const events=(main?'':'https://pidgoretskyymaietok.com')+'/admin-restaurant';
  useEffect(()=>{
    // Stage read-only work after the first screen paints. A tap always takes
    // priority and mounts immediately, even on data-saving connections.
    if(!role||(navigator as Navigator&{connection?:{saveData?:boolean}}).connection?.saveData)return;
    const timers:number[]=[];
    function schedule(){
      timers.splice(0).forEach(id=>window.clearTimeout(id));
      if(document.hidden)return;
      const warm=(key:View,delay:number)=>timers.push(window.setTimeout(()=>{
        mount(prev=>prev[key]?prev:{...prev,[key]:true});
      },delay));
      warm('calendar',200);
      if(edit)warm('journal',800);
    }
    schedule();
    document.addEventListener('visibilitychange',schedule);
    return()=>{document.removeEventListener('visibilitychange',schedule);timers.forEach(id=>window.clearTimeout(id));};
  },[role,edit]);
  useEffect(()=>{
    const restore=(e:PageTransitionEvent)=>{if(e.persisted)location.reload();};
    window.addEventListener('pageshow',restore);
    // No bookings or staff data are sent across tabs.
    if(typeof BroadcastChannel!=='undefined'){
      const channel=new BroadcastChannel('pm:desk-logout');
      channel.onmessage=e=>{if(e.data==='logout')location.reload();};
      logoutChannel.current=channel;
    }
    return()=>{
      window.removeEventListener('pageshow',restore);
      logoutChannel.current?.close();logoutChannel.current=null;
    };
  },[]);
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
      logoutChannel.current?.postMessage('logout');
      location.replace(main?'/admin/login':'/reservations');
    } catch {setError(true);setLeaving(false);}
  };
  function activate(v:View,chosen:Context,open?:JournalStart) {
    // Keep the current view's table and filters for ordinary tab switches.
    // A shortcut may target a different day or request a fresh dialog.
    if(v==='calendar')setBoard(prev=>({
      ...chosen,key:prev.key+Number(prev.hotel!==chosen.hotel||prev.day!==chosen.day),
      routeID:prev.routeID+Number(Boolean(chosen.room||chosen.create)),
    }));
    if(v==='journal'&&open)setJournal(prev=>({key:prev.key+1,start:open}));
    mount(prev=>prev[v]?prev:{...prev,[v]:true});
    setContext({hotel:chosen.hotel,day:chosen.day});
    setView(v);
  }
  function go(next:View,ctx?:Context,open?:JournalStart) {
    menu.current?.close();
    const v=allowed(next);
    if(v===view&&!ctx&&!open)return;
    const chosen=ctx||{hotel:context.hotel,day:context.day};
    const url=new URL(location.href);
    url.searchParams.set('view',v);
    url.searchParams.delete('hotel');url.searchParams.delete('day');
    if(v==='calendar'||v==='chat'){
      url.searchParams.set('hotel',chosen.hotel);url.searchParams.set('day',chosen.day);
    }
    scrollPositions.current[view]=window.scrollY;
    history.pushState({},'',url);
    activate(v,chosen,open);
    const top=ctx||open?0:scrollPositions.current[v]||0;
    requestAnimationFrame(()=>window.scrollTo({top,behavior:'instant'}));
  }
  const sync=useCallback((hotel:Hotel,day:string)=>{
    setContext(prev=>prev.hotel===hotel&&prev.day===day?prev:{hotel,day});
    const url=new URL(location.href);
    if(url.searchParams.get('day')===day&&url.searchParams.get('hotel')===hotel)return;
    url.searchParams.set('day',day);url.searchParams.set('hotel',hotel);
    history.replaceState({},'',url);
  },[]);
  const syncBoard=useCallback((hotel:Hotel,day:string)=>{
    setBoard(prev=>prev.hotel===hotel&&prev.day===day?prev:{hotel,day,key:prev.key,routeID:prev.routeID});
    sync(hotel,day);
  },[sync]);
  const calendar=(hotel:Hotel,day:string,room?:number,create?:boolean,checkout?:string)=>go('calendar',{hotel,day,room,create,checkout});
  useEffect(()=>{
    function back(){
      menu.current?.close();
      const q=new URLSearchParams(location.search),hotel=q.get('hotel'),day=q.get('day');
      activate(allowed(q.get('view')),{hotel:isHotel(hotel)?hotel:initialHotel||'manor',day:isoDate(day)?day:initialDay||todayKyiv()});
    }
    const timer=setInterval(()=>setToday(todayKyiv()),30000);
    window.addEventListener('popstate',back);
    return ()=>{clearInterval(timer);window.removeEventListener('popstate',back);};
  },[role,main,initialHotel,initialDay]);
  const tab=(key:View)=><button type="button" key={key} onClick={()=>go(key)} aria-current={key===view?'page':undefined}>
    <Icon name={key}/><span>{captions[key]}</span></button>;
  const navigation=(small:boolean)=><div className={css.navBody}>
    <div className={css.brand}><span aria-hidden="true"/><strong>PMaietok</strong>{small&&<button className={css.icon} aria-label="Закрити меню" onClick={()=>menu.current?.close()}><Icon name="close"/></button>}</div>
    <nav aria-label="Робочі розділи" className={css.nav}>
      {sections.map(tab)}
      {!role&&<a href={'https://'+journalHost}><Icon name="journal"/>Журнал і шахматка<Icon name="open" size={15}/></a>}
      <h2>Робота зі зміною</h2>
      {tools.slice(0,3).map(k=>main?tab(k):<a key={k} href={'https://pidgoretskyymaietok.com/admin?view='+k}><Icon name={k}/>{captions[k]}<Icon name="open" size={15}/></a>)}
      <a href={events}><Icon name="events"/>Події<Icon name="open" size={15}/></a>
      {main&&tab('vacancies')}
    </nav>
    <div className={css.account}>
      <b aria-hidden="true">{(name||email).trim().slice(0,1).toLocaleUpperCase('uk')}</b>
      <span><strong>{name===email?email.split('@')[0]:name}</strong><small title={edit?'Суперадміністратор':'Адміністратор'}>{edit?'Повний доступ':'Адміністратор'}</small></span>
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
        <h1>{view==='home'?'Огляд зміни':captions[view]}</h1>
        <span className={css.date}><Icon name="calendar" size={17}/>{dateFormat.format(new Date(today+'T12:00:00Z'))} · Київ</span>
        {view==='home'&&edit?<button type="button" className={css.primary} aria-label="Нове бронювання" onClick={()=>calendar(context.hotel,today,undefined,true)}><Icon name="plus" size={18}/><span>Бронювання</span></button>:<span className={css.spacer}/>}
      </header>
      <div className={css.content}>
        {role&&mounted.home&&<div hidden={view!=='home'}>
          <Overview active={view==='home'} canEdit={edit} aiEnabled={aiEnabled} onCalendar={calendar} onJournal={open=>go('journal',undefined,open)} events={events}/>
        </div>}
        {edit&&mounted.journal&&<div hidden={view!=='journal'}>
          <Journal key={journal.key} active={view==='journal'} name={name} aiEnabled={aiEnabled} start={journal.start}
            defaultHotel={context.hotel} defaultDay={context.day} onCalendar={calendar}/>
        </div>}
        {role&&mounted.calendar&&<div hidden={view!=='calendar'}>
          <OpsBoard key={board.key} active={view==='calendar'} displayName={name} canEdit={edit} journalMode workspace
            routeID={board.routeID} initialHotel={board.hotel} initialDay={board.day} initialRoom={board.room}
            initialNew={board.create} initialCheckout={board.checkout} onContextChange={syncBoard} onChat={edit?()=>go('chat'):undefined}/>
        </div>}
        {view==='chat'&&edit&&<DeskChat hotel={context.hotel} day={context.day} onCalendar={calendar} onContextChange={sync} aiEnabled={aiEnabled} historyRef={chatHistory}/>}
        {main&&view==='report'&&<Suspense fallback={<p className={css.message} role="status">Відкриваємо звіт…</p>}>
          <PaymentReport/>
        </Suspense>}
        {main&&(view==='pool'||view==='hotel'||view==='vacancies')&&<Suspense key={view} fallback={<p className={css.message} role="status">Завантажуємо…</p>}>
          <AdminDashboard section={view} email={email} onReport={()=>go('report')}/>
        </Suspense>}
      </div>
    </div>
    {!!sections.length&&<nav className={css.bottom} aria-label="Основні розділи">{sections.map(tab)}</nav>}
  </div>;
}
