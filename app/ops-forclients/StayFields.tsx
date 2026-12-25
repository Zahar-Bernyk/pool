import {useEffect,useMemo,useState} from 'react';
import {addDays,isoDate,roomLabel,roomLayout,sharingLabel,type Calendar,type Change,type Hotel,type Sharing} from '@/lib/ops/types';
import {BoardError,readMonths,type BoardIdentity} from './ops-requests';
import {checkStay,guestsFrom,missingMonths,nightLabel,stayNights} from './stay';
import css from './ops.module.css';

// Reuse the displayed month. If the user extends a stay into another month,
// only fetch missing months. Never hold up a long stay on a large fan-out.
export function useStayPreview(data:Calendar|null,months:string,hotel:Hotel,change:Change|undefined,raw:string,
  api:string,actor:BoardIdentity,active:boolean,lock:()=>void){
  const booking=change?.action==='book'||change?.action==='edit';
  const missing=useMemo(()=>booking?missingMonths(change,months).join(','):'',
    [booking,change?.check_in,change?.check_out,months]);
  const [extra,setExtra]=useState<{data:Calendar,key:string,entries:Calendar['entries']|null}|null>(null);
  const short=missing.split(',').length<=2;
  useEffect(()=>{
    if(!data||!active||!missing||!short){setExtra(null);return;}
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      readMonths(api,hotel,missing,actor,controller.signal).then(calendar=>{
        if(!controller.signal.aborted)setExtra({data,key:missing,entries:calendar.entries});
      }).catch(error=>{
        if(controller.signal.aborted)return;
        if(error instanceof BoardError&&error.expired){lock();return;}
        setExtra({data,key:missing,entries:null});
      });
    },180);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[api,actor,hotel,missing,data,short,active,lock]);
  const additional=extra?.data===data&&extra.key===missing?extra.entries:undefined;
  const complete=!missing||Boolean(additional);
  const calendar=useMemo(()=>{
    if(!data||!additional)return data;
    const known=new Set(data.entries.map(e=>(e.origin||'internal')+e.id));
    return {...data,entries:data.entries.concat(additional.filter(e=>!known.has((e.origin||'internal')+e.id)))};
  },[data,additional]);
  if(!booking||!calendar)return null;
  const guests=guestsFrom(raw);
  const info=checkStay(calendar,change,guests,complete);
  return {calendar,guests,info,complete,pending:!complete&&short&&additional===undefined};
}
type Preview=NonNullable<ReturnType<typeof useStayPreview>>;

const ukDay=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',timeZone:'UTC'});
const dateHint=(day:string)=>isoDate(day)?<span>{ukDay.format(new Date(day))}</span>:null;

export function StayFields({change,patch,raw,setGuests,preview,refresh}:{
  change:Change;patch:(v:Partial<Change>)=>void;raw:string;setGuests:(v:string)=>void;
  preview:Preview;refresh:()=>void;
}) {
  const {calendar,info,guests,complete,pending}=preview;
  const {check_in:start='',check_out:end='',room,action}=change;
  const nights=stayNights(start,end);
  const valid=isoDate(start)&&start<'2100-01-01';
  const fits=(n:number)=>valid&&n>=1&&n<=370&&addDays(start,n)<='2100-01-01';
  const setNights=(n:number)=>{if(fits(n))patch({check_out:addDays(start,n)});};
  const selected=calendar.rooms.find(r=>r.number===room);
  const busy=new Map<number,string>();
  for(const e of calendar.entries){
    if((e.origin||e.id!==change.id)&&e.check_in<end&&e.check_out>start){
      if(!busy.has(e.room)||e.kind==='booking')busy.set(e.room,e.kind==='closed'?'закрито':e.origin?'онлайн':'є гості');
    }
  }
  const blocked=info.reason||info.names;
  const available=!selected&&complete&&valid&&nights>0&&nights<=370
    ?calendar.rooms.filter(r=>!busy.has(r.number)&&r.capacity>=Math.max(1,guests.length)):[];
  const showSharing=info.shared||change.sharing!=='private';
  const sharing=<label>Підселення<select value={change.sharing||'private'} onChange={e=>patch({sharing:e.target.value as Sharing})}>
    {Object.entries(sharingLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}
  </select></label>;
  return <>
    <label>Номер або будиночок
      <select aria-label="Номер або будиночок" value={room||''} onChange={e=>patch({room:Number(e.target.value)})} required>
        <option value="" disabled>Виберіть номер або будиночок</option>
        {calendar.rooms.map(r=><option key={r.number} value={r.number}>{roomLabel(r)} · {roomLayout(r)} · до {r.capacity}{busy.has(r.number)?' · '+busy.get(r.number):''}</option>)}
      </select>
    </label>
    <div className={css.stayDates}>
      <label><span className={css.guestHint}>Заїзд {dateHint(start)}</span><input aria-label="Заїзд" type="date" min="2020-01-01" max="2099-12-31" value={start} required onChange={e=>{
        const check_in=e.target.value;
        if(action==='book'&&isoDate(check_in)&&check_in<'2100-01-01'){
          const target=addDays(check_in,nights>0&&nights<=370?nights:1);
          patch({check_in,check_out:target>'2100-01-01'?'2100-01-01':target});
        }else patch({check_in});
      }}/></label>
      <label><span className={css.guestHint}>Виїзд {dateHint(end)}</span><input aria-label="Виїзд" type="date" min={valid?addDays(start,1):undefined} max="2100-01-01" value={end} required
        onChange={e=>patch({check_out:e.target.value})}/></label>
    </div>
    <div className={css.stayLength}>
      <div className={css.nightStep}>
        <button type="button" aria-label="Забрати ніч" disabled={!fits(nights-1)} onClick={()=>setNights(nights-1)}>−</button>
        <output aria-live="polite">{nightLabel(nights)}</output>
        <button type="button" aria-label="Додати ніч" disabled={!fits(nights+1)} onClick={()=>setNights(nights+1)}>+</button>
      </div>
      <div className={css.presets} role="group" aria-label="Кількість ночей">
        {[1,2,3,7].map(n=><button key={n} type="button" aria-label={nightLabel(n)} aria-pressed={nights===n} disabled={!fits(n)} onClick={()=>setNights(n)}>{n}</button>)}
      </div>
    </div>
    {available.length>0&&<div className={css.alternatives}><span>Вільні на ці дати</span>
      {available.map(r=><button key={r.number} type="button" title={roomLayout(r)} onClick={()=>patch({room:r.number})}>{roomLabel(r)}</button>)}
    </div>}
    {((blocked&&!available.length)||info.closed||!complete)&&<div className={css.stayAdvice}>
      <div role="status">
        {info.reason&&<p>{info.reason}</p>}
        {info.names&&<p>{info.names}</p>}
        {!complete&&<p>{pending?'Перевіряємо решту ночей…':'Дати за межами календаря перевіримо під час збереження.'}</p>}
      </div>
      {info.closed&&<label className={css.checkbox}><input type="checkbox" required checked={Boolean(change.reopen)}
        onChange={e=>patch({reopen:e.target.checked})}/> Відкрити закритий номер лише на вибрані ночі</label>}
      {info.others.length>0&&<div className={css.alternatives}><span>Вільні на ці дати</span>
        {info.others.map(r=><button key={r.number} title={roomLayout(r)} type="button" onClick={()=>patch({room:r.number})}>{roomLabel(r)}</button>)}
      </div>}
      {(info.shared||info.closed||info.names)&&<button type="button" className={css.retryStay} onClick={refresh}>Оновити доступність</button>}
    </div>}
    <label>
      <span className={css.guestHint}>Гості <span>{selected?'До '+selected.capacity+' · ':''}по одному на рядок</span></span>
      <textarea aria-label="Гості" placeholder="Прізвище та ім’я" value={raw} rows={Math.min(5,Math.max(2,guests.length+1))}
        onChange={e=>setGuests(e.target.value)} required autoComplete="off" maxLength={820}/>
    </label>
    {showSharing&&sharing}
    <details className={css.moreStay} open={change.note?true:undefined}>
      <summary>{showSharing?'Примітка':'Примітка й підселення'}</summary>
      {!showSharing&&sharing}
      <label>Примітка<textarea maxLength={1000} value={change.note||''} onChange={e=>patch({note:e.target.value})} rows={2}/></label>
    </details>
  </>;
}
