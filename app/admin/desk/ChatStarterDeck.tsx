'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {addDays, isoDate, monthValid, todayKyiv} from '@/lib/ops/types';
import css from './chat-starter.module.css';

const clock = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Kyiv', hourCycle:'h23', hour:'2-digit'});
const shortDate = new Intl.DateTimeFormat('uk-UA', {day:'numeric', month:'long', timeZone:'UTC'});

const abbreviatedDate = new Intl.DateTimeFormat('uk-UA', {day:'numeric', month:'short', timeZone:'UTC'});
function stayDate(day:string, year:string) {
  const label = abbreviatedDate.format(new Date(day + 'T00:00:00Z'));
  return day.startsWith(year) ? label : label + ' ' + day.slice(0,4);
}

function greeting() {
  const hour = Number(clock.format(new Date()));
  if (hour < 5 || hour >= 23) return 'Доброї ночі';
  if (hour < 12) return 'Доброго ранку';
  return hour < 18 ? 'Добрий день' : 'Добрий вечір';
}

const paths = {
  bed: 'M2 19v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6M2 17h20M4 11V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4m-8-6v6',
  guests: 'M2 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M8.5 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7ZM16 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v1',
  movements: 'M3 7h17l-4-4m5 14H4l4 4',
  month: 'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM8 3v4m8-4v4M3 10h18M8 14h2m4 0h2m-8 3h2',
  order: 'M5 6h14M5 12h14M5 18h9',
  payment: 'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM2 10h20M6 15h4',
};

function Glint() {
  const gradient = useId();
  return <svg className={css.glint} aria-hidden="true" viewBox="0 0 100 100" width="64" height="64">
    <defs>
      <linearGradient id={gradient} x1="20%" y1="95%" x2="70%" y2="0%">
        <stop stopColor="#173ed8"/><stop offset=".5" stopColor="#346bff"/><stop offset="1" stopColor="#88d1ff"/>
      </linearGradient>
    </defs>
    {[0,90,180,270].map(angle => <path key={angle} transform={'rotate(' + angle + ' 50 50)'}
      d="M50 3Q53 3 54 7C61 30 70 39 93 46Q97 47 97 50H63Q53 47 50 37Z" fill={'url(#' + gradient + ')'}/>)}
  </svg>;
}

const nightsLabel = (n:number) => n === 1 ? '1 ніч' : n === 7 ? '7 ночей' : n + ' ночі';

type Props = {
  day:string; journal?:boolean; disabled?:boolean; composing?:boolean; onAsk:(prompt:string)=>void;
  onDayChange?:(day:string)=>void;
};

export function ChatStarterDeck({day, journal = false, disabled = false, composing = false, onAsk, onDayChange}:Props) {
  const [hello, setHello] = useState(greeting);
  const [today, setToday] = useState(todayKyiv);
  const [index, setIndex] = useState(0);
  const [duration, setDuration] = useState(1);
  const nights = isoDate(addDays(day, duration)) ? duration : 1;
  const end = addDays(day, nights);
  const checkout = end.split('-').reverse().join('.');
  const year = today.slice(0,4);
  const availability = stayDate(day, year) + ' → ' + stayDate(end, year);
  const showFilters = !journal && onDayChange;
  const drag = useRef<{id:number; x:number; y:number} | null>(null);
  const dragged = useRef(false);
  const label = shortDate.format(new Date(day + 'T00:00:00Z')) + (day.startsWith(year) ? '' : ' ' + day.slice(0,4));
  const date = day.split('-').reverse().join('.');
  const cards = journal ? [
    {icon:paths.month, title:'За місяць', subtitle:'Підсумки журналу', prompt:'Покажи підсумки журналу за цей місяць.'},
    {icon:paths.order, title:'Замовлення', subtitle:'Кількість за цей місяць', prompt:'Скільки замовлень цього місяця?'},
    {icon:paths.payment, title:'Завдатки', subtitle:'Записи за цей місяць', prompt:'Скільки записів про завдатки цього місяця?'},
  ] : [
    {icon:paths.bed, title:'Вільні номери',
      subtitle:nights === 1 ? 'На одну ніч з ' + label : availability,
      prompt:nights === 1 ? 'Які номери вільні на одну ніч з ' + date + '?' : 'Які номери вільні з ' + date + ' до ' + checkout + '?' },
    {icon:paths.guests, title:'Хто проживає', subtitle:'Гості на ' + label, prompt:'Покажи всі бронювання на ' + day},
    {icon:paths.movements, title:'Заїзди й виїзди', subtitle:'План на ' + label, prompt:'Покажи заїзди й виїзди на ' + date + '.'},
  ];
  const card = cards[index];
  const caption = (item:typeof card, i:number) => <>
    <span className={css.symbol} data-tone={i}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d={item.icon}/>
      </svg>
    </span>
    <span className={css.copy} key={item.title}><strong>{item.title}</strong><span>{item.subtitle}</span></span>
  </>;
  const move = (delta:number) => {
    if (!disabled) setIndex(i => (i + delta + cards.length) % cards.length);
  };
  useEffect(() => {
    const update = () => { setHello(greeting()); setToday(todayKyiv()); };
    update();
    document.addEventListener('visibilitychange', update);
    const timer = window.setInterval(update, 60_000);
    return () => { document.removeEventListener('visibilitychange', update); window.clearInterval(timer); };
  }, []);

  // Keep the selected duration and deck position while a message is being edited.
  if (composing) return <div className={css.welcome} data-composing="true">
    <Glint/>
    <h2><span suppressHydrationWarning>{hello}</span><span>{journal ? 'Що підсумувати?' : 'Чим допомогти?'}</span></h2>
  </div>;
  return <div className={css.welcome}>
    <Glint/>
    <h2><span suppressHydrationWarning>{hello}</span><span>{journal ? 'Що підсумувати?' : 'Чим допомогти?'}</span></h2>
    {showFilters && <div className={css.dates} role="group" aria-label="Дата запиту">
      <button type="button" aria-label="Попередній день" disabled={disabled || day <= '2020-01-01'} onClick={() => onDayChange(addDays(day,-1))}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m13 4-6 6 6 6"/></svg>
      </button>
      <label title={date}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths.month}/></svg>
        <span suppressHydrationWarning>{day === today ? 'Сьогодні, ' + stayDate(day, year) : label}</span>
        <input aria-label="Обрана дата" type="date" min="2020-01-01" max="2099-12-31" disabled={disabled}
          value={day} onChange={e => {
            const value = e.target.value;
            if (isoDate(value) && monthValid(value.slice(0,7))) onDayChange(value);
          }}/>
      </label>
      <button type="button" aria-label="Наступний день" disabled={disabled || day >= '2099-12-31'} onClick={() => onDayChange(addDays(day,1))}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m7 4 6 6-6 6"/></svg>
      </button>
    </div>}
    <div className={css.spread} role="group" aria-label="Швидкі запити">
      {cards.map((item,i) => <button key={item.title} type="button" disabled={disabled} onClick={() => onAsk(item.prompt)}>
        {caption(item,i)}
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M5 15 15 5M5 5h10v10"/></svg>
      </button>)}
    </div>
    <div className={css.stack} role="group" aria-label="Швидкі запити" onKeyDown={e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault(); move(e.key === 'ArrowRight' ? 1 : -1);
    }} onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || disabled) return;
      dragged.current = false;
      drag.current = {id:e.pointerId, x:e.clientX, y:e.clientY};
      // Capture on the actual button so a tap still triggers its native click.
      (e.target as Element).closest('button')?.setPointerCapture(e.pointerId);
    }} onPointerCancel={() => {drag.current = null;}} onPointerUp={e => {
      const start = drag.current;
      if (!start || start.id !== e.pointerId) return;
      drag.current = null;
      const x = e.clientX - start.x, y = e.clientY - start.y;
      dragged.current = Math.max(Math.abs(x), Math.abs(y)) > 15;
      if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(y)) move(x < 0 ? 1 : -1);
    }} onClickCapture={e => {
      // A swipe finishing inside either button must never submit a request.
      if (dragged.current && e.detail > 0) {e.preventDefault(); e.stopPropagation();}
      dragged.current = false;
    }}>
      <button type="button" className={css.ask} aria-live="polite" aria-atomic="true" disabled={disabled} onClick={() => onAsk(card.prompt)}>
        {caption(card,index)}
      </button>
      <button type="button" className={css.next} disabled={disabled} title="Наступна підказка"
        aria-label={'Наступна підказка. Зараз ' + (index+1) + ' з ' + cards.length} onClick={() => move(1)}>
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 4 6 6-6 6"/></svg>
        <span className={css.dots} aria-hidden="true">
          {cards.map((item,i) => <i key={item.title} data-active={i===index}/>)}
        </span>
      </button>
    </div>
    {showFilters && <div className={css.nights} data-active={index === 0} role="group" aria-label="Тривалість пошуку вільних номерів">
      <span>Вільні номери на</span>
      {[1,2,3,7].map(n => <button key={n} type="button" aria-pressed={nights === n}
        disabled={disabled || !isoDate(addDays(day,n))} onClick={() => setDuration(n)}>{nightsLabel(n)}</button>)}
    </div>}
  </div>;
}
