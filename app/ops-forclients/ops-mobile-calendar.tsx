import { useRef, useState, type FormEvent } from 'react';
import { addDays, isoDate, monthValid, roomLabel, roomLayout, withoutLongDashes, type Calendar } from '@/lib/ops/types';
import {stayDates} from './stay';
import css from './ops.module.css';

const localDay=(day:string)=>new Date(day+'T00:00:00Z');
const fullDate=new Intl.DateTimeFormat('uk-UA',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
const weekday=new Intl.DateTimeFormat('uk-UA',{weekday:'short',timeZone:'UTC'});
const printableDate=(day:string)=>fullDate.format(localDay(day));
export const isCalendarDay=(v:string)=>isoDate(v)&&monthValid(v.slice(0,7));

export function MobileDayPicker({day,today,onDayChange,canBook,onBook}:{
  day:string;today:string;onDayChange:(d:string)=>void;canBook:boolean;onBook:()=>void;
}) {
  const [jumpOpen,setJumpOpen]=useState(false);
  const dateField=useRef<HTMLInputElement>(null);
  const start=addDays(day,-localDay(day).getUTCDay());
  const week=Array.from({length:7},(_,i)=>addDays(start,i));
  const previous=addDays(day,-7),next=addDays(day,7);
  const pick=(d:string)=>{setJumpOpen(false);onDayChange(d);};
  function jump(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const value=dateField.current?.value;
    if(value&&isCalendarDay(value))pick(value);
  }

  return <div className={css.mobileDate}>
    <div className={css.mobileDayTitle}>
      <div><p className={css.eyebrow}>Календар</p><h2>{printableDate(day)}</h2></div>
      {canBook&&<button className={css.primary} type="button" onClick={onBook}>+ Бронювання</button>}
    </div>
    <div className={css.weekControls}>
      <button className={css.iconButton} aria-label="Попередній тиждень" disabled={!isCalendarDay(previous)} onClick={()=>pick(previous)}>‹</button>
      <button type="button" className={css.dateJump} aria-label={`Вибрати дату. Зараз ${printableDate(day)}`} aria-expanded={jumpOpen} aria-controls="ops-date-jump" onClick={()=>setJumpOpen(v=>!v)}>
        <span aria-hidden="true">{day.split('-').reverse().join('.')}</span>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <rect x="3" y="4.5" width="14" height="12.5" rx="2.25"/><path d="M7 3v3M13 3v3M3 8h14"/>
        </svg>
      </button>
      <button className={css.iconButton} aria-label="Наступний тиждень" disabled={!isCalendarDay(next)} onClick={()=>pick(next)}>›</button>
      <button className={css.ghost} onClick={()=>pick(today)}>Сьогодні</button>
    </div>
    {jumpOpen&&<form className={css.dateJumpForm} id="ops-date-jump" onSubmit={jump}>
      <input ref={dateField} type="date" aria-label="Нова дата" min="2020-01-01" max="2099-12-31" defaultValue={day} required/>
      <button className={css.primary} type="submit">Перейти</button>
    </form>}
    <div className={css.weekDays} role="group" aria-label="Дні тижня">
      {week.map(d=><button key={d} aria-label={printableDate(d)} aria-pressed={d===day} aria-current={d===today?'date':undefined} disabled={!isCalendarDay(d)} onClick={()=>pick(d)}>
        <span>{weekday.format(localDay(d))}</span><strong>{Number(d.slice(-2))}</strong>
      </button>)}
    </div>
  </div>;
}

export function MobileRoomList({day,data,onPick,canEdit}:{
  day:string;data:Calendar;canEdit:boolean;onPick:(room:number)=>void;
}) {
  const current=data.entries.filter(e=>e.check_in<=day&&e.check_out>day);
  return <div className={css.mobileRooms}>
    {data.rooms.length===0?<p className={css.muted}>Немає номерів для показу.</p>:
      <ul className={css.roomList} aria-label="Номери на вибрану ніч">
        {data.rooms.map(room=>{
          const entries=current.filter(e=>e.room===room.number);
          const bookings=entries.filter(e=>e.kind==='booking');
          const closed=entries.some(e=>e.kind==='closed');
          const status=bookings.length?'Заброньовано':closed?'Закрито':canEdit?'+ Забронювати':'Вільно';
          const guests=bookings.flatMap(e=>e.guests);
          return <li key={room.number}>
            <button type="button" className={css.roomCard} data-free={canEdit&&!entries.length||undefined} onClick={()=>onPick(room.number)}>
              <span className={css.roomCardHead}>
                <strong>{roomLabel(room)}</strong>
                <span className={`${css.statusPill} ${bookings.length?css.booked:closed?css.closed:''}`}>{status}</span>
              </span>
              <span className={css.roomCardLayout}>{roomLayout(room)} · до {room.capacity} осіб</span>
              {guests.length>0&&<span className={css.roomCardGuests}>{guests.map((guest,index)=><span key={index}>{withoutLongDashes(guest)}</span>)}</span>}
              {entries.length===1&&<span className={css.roomCardPeriod}>{stayDates(entries[0].check_in,entries[0].check_out)}</span>}
            </button>
          </li>;
        })}
      </ul>}
  </div>;
}
