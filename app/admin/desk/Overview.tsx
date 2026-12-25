import {useCallback,useEffect,useRef,useState} from 'react';
import {hotelNames,type Hotel} from '@/lib/ops/types';
import type {ShiftData} from '@/lib/ops/shift-check';
import type {JournalStart} from '@/app/reservations/journal';
import {Icon} from './Icon';
import css from './desk.module.css';

const when=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',timeZone:'Europe/Kyiv'});
const clock=new Intl.DateTimeFormat('uk-UA',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Kyiv'});
const date=(day:string)=>when.format(new Date(day+'T12:00:00Z'));
type Snapshot=ShiftData&{advice?:string;checkedAt:number};
type Props={active:boolean;canEdit:boolean;aiEnabled:boolean;events:string;onCalendar:(hotel:Hotel,day:string,room?:number,create?:boolean)=>void;onJournal:(start:JournalStart)=>void};
const status={free:'Вільно',booking:'Заброньовано',closed:'Закрито',hold:'Очікує оплати'};
type State = keyof typeof status;
const states = Object.keys(status) as State[];
const filters = {all:'Усі',free:'Вільні',booking:'Зайняті',closed:'Закриті',hold:'Очікують оплати'} as const;
const empty = {all:'Немає номерів',free:'Немає вільних номерів',booking:'Немає зайнятих номерів',closed:'Немає закритих номерів',hold:'Немає номерів в очікуванні оплати'};
export function Overview({active,canEdit,aiEnabled,onCalendar,onJournal,events}:Props) {
  const [shift,setShift]=useState<Snapshot>(),[error,setError]=useState('');
  const [pending,setPending]=useState<'advice'|'refresh'|null>(null);
  const [expanded,expand]=useState(false);
  const [selected,select]=useState<keyof typeof filters>('all');
  const request=useRef<AbortController|null>(null);
  const updated=useRef(0);
  const read=useCallback(async(advice=false)=>{
    if(request.current)return;
    const c=new AbortController();request.current=c;
    const timer=setTimeout(()=>c.abort(),30000);
    setError('');setPending(advice?'advice':'refresh');
    try {
      const res=await fetch('/api/reservations/overview',{cache:'no-store',signal:c.signal,...(advice?
        {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'advice'})}:{})});
      const body=await res.json();
      if(request.current!==c)return;
      if(!res.ok){if(res.status===401||res.status===403)setShift(undefined);setError(body.error||'Оновіть огляд.');return;}
      updated.current=Date.now();
      setShift(body);
      if(advice&&!body.advice)setError('Порада AI тимчасово недоступна. Дані зміни оновлено.');
    } catch {if(request.current===c)setError('Немає зв’язку. Спробуйте оновити огляд.');}
    finally {clearTimeout(timer);if(request.current===c){request.current=null;setPending(null);}}
  },[]);
  useEffect(()=>()=>{request.current?.abort();request.current=null;},[]);
  useEffect(()=>{
    const wake=()=>{if(active&&!document.hidden&&Date.now()-updated.current>=15000)void read();};
    const invalidate=()=>{
      updated.current=0;
      // A report started before the update must not replace the next one.
      request.current?.abort();request.current=null;setPending(null);
      setShift(undefined);setError('');wake();
    };
    wake();
    const t=active?setInterval(wake,120000):undefined;
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('pm:refresh',invalidate);
    return ()=>{clearInterval(t);document.removeEventListener('visibilitychange',wake);window.removeEventListener('pm:refresh',invalidate);};
  },[active,read]);
  const metrics=shift?[
    {label:'Заїзди',icon:'arrive',focus:'arrival',value:shift.hotels.reduce((sum,h)=>sum+h.arrivals,0)},
    {label:'Виїзди',icon:'leave',focus:'departure',value:shift.hotels.reduce((sum,h)=>sum+h.departures,0)},
    {label:'Події',icon:'events',focus:'event',value:shift.events},
    {label:'Замовлення',icon:'orders',focus:'order',value:shift.orders}
  ] as const:[];
  const free=shift?.hotels.reduce((n,h)=>n+h.free,0)??0;
  const total=shift?.hotels.reduce((n,h)=>n+h.total,0)??0;
  const hasRooms=shift?.hotels.every(h=>h.rooms?.length===h.total);
  const counts={all:total,free:0,booking:0,closed:0,hold:0};
  if(hasRooms) for(const h of shift?.hotels??[]) for(const room of h.rooms??[]) counts[room.state]++;
  const filter=hasRooms?selected:'all';
  return <main className={css.overview}>
    <div className={css.row}>
      <h2>Сьогодні{shift&&<span>, {date(shift.day)}</span>}</h2>
      <div className={css.refresh}>
        {shift&&<span>Оновлено о {clock.format(shift.checkedAt*1000)}</span>}
        <button type="button" aria-label="Оновити огляд" title="Оновити огляд" className={css.icon} onClick={()=>read()} disabled={!!pending}><Icon name="refresh" size={17}/></button>
      </div>
    </div>
    {error&&<p className={css.problem} role="alert">{error} <button onClick={()=>read()} disabled={!!pending}>Оновити</button></p>}
    {!shift&&!error&&<p role="status" className={css.message}>Перевіряємо бронювання…</p>}
    {shift&&<>
      <div className={css.metrics} data-metrics={metrics.filter(item=>item.value!=null).length}>
        <section className={css.availability}>
          <svg aria-hidden="true" viewBox="0 0 198 178" fill="none" stroke="currentColor" strokeWidth=".65">
            {Array.from({length:27},(_,i)=><ellipse key={i} cx={112+i*.8} cy="95" rx="88" ry={43+i*.68} transform={'rotate('+(i*3-76)+' 111 94)'}/>)}
          </svg>
          <h3><Icon name="hotel" size={21}/>Вільні номери</h3>
          <strong>{free}<small> / {total}</small></strong>
          <div>{shift.hotels.map(h=><button type="button" key={h.hotel} onClick={()=>onCalendar(h.hotel,shift.day)}
            aria-label={hotelNames[h.hotel]+', вільно '+h.free+' з '+h.total+'. Відкрити шахматку'}>
            {h.hotel==='manor'?'Маєток':'Опал'} {h.free}/{h.total}<Icon name="open" size={14}/>
          </button>)}</div>
        </section>
        {metrics.map(({label,icon,focus,value})=>{
          if(value==null)return null;
          const item=<><span><i data-focus={focus}><Icon name={icon} size={19}/></i>{label}</span><strong>{value}</strong>{canEdit&&<Icon name="open" size={16}/>}</>;
          return canEdit?<button type="button" key={focus} onClick={()=>onJournal({focus,confirmed:focus==='event'||focus==='order'})}>{item}</button>:<div key={focus}>{item}</div>;
        })}
      </div>
      <div className={css.columns}>
        <section className={css.rooms}>
          <div className={css.roomTitle}>
            <h3>Номери</h3>
            {hasRooms&&<span className={css.resultCount} role="status" aria-atomic="true">
              {filter==='all'?'Усього '+total:filters[filter]+' · '+counts[filter]+' з '+total}
            </span>}
          </div>
          {hasRooms&&<div className={css.legend} role="group" aria-label="Показати номери">
            {(Object.keys(filters) as (keyof typeof filters)[]).map(key=>key==='hold'&&!counts.hold&&filter!==key?null:
              <button key={key} type="button" aria-pressed={filter===key} onClick={()=>select(filter===key?'all':key)}>
                {key!=='all'&&<i aria-hidden="true" data-state={key}/>}{filters[key]}{key!=='all'&&<b>{counts[key]}</b>}
              </button>)}
          </div>}
          {shift.hotels.map(({hotel,free,total,rooms})=>{
            const visible=rooms?.filter(r=>filter==='all'||r.state===filter);
            const distribution=states.map(state=>({state,value:rooms?.filter(r=>r.state===state).length??0})).filter(r=>r.value);
            return <section className={css.hotel} data-hotel={hotel} key={hotel}>
            <button className={css.hotelName} type="button" onClick={()=>onCalendar(hotel,shift.day)}>
              <strong>{hotelNames[hotel]}</strong><span>Вільно {free} з {total}</span><Icon name="arrow" size={16}/>
            </button>
            {hasRooms&&<div className={css.distribution} role="img" aria-label={hotelNames[hotel]+'. '+distribution.map(r=>status[r.state]+' '+r.value).join(', ')}>
              {distribution.map(({state,value})=><i key={state} data-state={state} style={{flex:value}}/>)}
            </div>}
            {!hasRooms?<p className={css.noFree}>Відкрийте шахматку для перегляду номерів</p>:
              !visible?.length?<p className={css.noFree}>{empty[filter]}</p>:<div className={css.roomGrid}>{visible.map(({number,state})=>{
              const house=hotel==='manor'&&number>=901&&number<=903;
              const name=house?'Будинок '+(number-900):'№'+number;
              const create=canEdit&&state==='free';
              const label=name+' · '+status[state]+(create?' · Забронювати':'');
              return <button type="button" key={number} data-state={state} data-house={house} onClick={()=>onCalendar(hotel,shift.day,number,create)}
                title={label} aria-label={hotelNames[hotel]+' '+label}>{house?name:number}</button>;
            })}</div>}
          </section>})}
        </section>
        <section className={css.issues}>
          <h3>Перевірка зміни{!!shift.findings.length&&<span>{shift.findings.length}</span>}</h3>
          <p>{date(shift.day)} → {date(shift.through)}</p>
          {!shift.findings.length&&<div className={css.clear}><Icon name="check"/>Накладок не виявлено</div>}
          <div>{shift.findings.slice(0,expanded?undefined:3).map(f=>{
            const item=<><span><small>{date(f.day)}</small><strong>{f.title}</strong><span>{f.detail}</span></span><Icon name="arrow" size={16}/></>;
            if(f.hotel)return <button key={f.id} className={css.finding} data-priority={f.priority} onClick={()=>onCalendar(f.hotel!,f.day,f.room)}>{item}</button>;
            return canEdit?<button key={f.id} className={css.finding} data-priority={f.priority} onClick={()=>onJournal(f.day===shift.day?{focus:'event'}:{upcomingEvents:true})}>{item}</button>:
              <a key={f.id} href={events} className={css.finding}>{item}</a>;
          })}</div>
          {shift.findings.length>3&&<button className={css.expand} aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?'Згорнути':'Показати всі ('+shift.findings.length+')'}</button>}
          {canEdit&&<button className={css.addEntry} type="button" onClick={()=>onJournal({create:true})}><Icon name="plus" size={17}/>Додати запис у журнал</button>}
          {shift.advice&&<p className={css.advice} role="status">{shift.advice}</p>}
          {canEdit&&aiEnabled&&<button className={css.ask} type="button" onClick={()=>read(true)} disabled={!!pending}><Icon name="spark" size={18}/>{pending==='advice'?'Аналізую зміну…':'Що перевірити спочатку?'}</button>}
        </section>
      </div>
    </>}
  </main>;
}
