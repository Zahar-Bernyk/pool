import {addDays,isoDate,roomLabel,type Calendar,type Change,type Entry} from '@/lib/ops/types';

export function stayNights(start?:string,end?:string) {
  if(!isoDate(start)||!isoDate(end)||start>=end)return 0;
  return (Date.parse(end)-Date.parse(start))/86400000;
}

export function selectNights(first:string,last:string) {
  const [check_in,finalNight]=first<=last?[first,last]:[last,first];
  return {check_in,check_out:addDays(finalNight,1)};
}

// Only join a single identifiable stay. Shared rooms and overlaps keep their
// own night buttons even if the displayed names happen to match.
export function nightSpans(nights:Entry[][]) {
  const joins=(a:Entry[],b:Entry[])=>a.length===1&&b.length===1&&Boolean(a[0].id)
    &&a[0].id===b[0].id&&a[0].room===b[0].room&&a[0].kind===b[0].kind&&a[0].origin===b[0].origin;
  return nights.map((items,index)=>{
    if(!items.length)return;
    const previous=index>0&&joins(items,nights[index-1]);
    const next=index+1<nights.length&&joins(items,nights[index+1]);
    if(previous)return next?'middle':'end';
    return next?'start':'single';
  });
}

// The label belongs to the first visible cell. Continue an edge only when
// this exact record occupies a night beyond the displayed calendar.
export function timelineRuns(days:string[],nights:Entry[][]) {
  const spans=nightSpans(nights);
  const runs=spans.map((span,index)=>{
    const entry=nights[index].length===1?nights[index][0]:undefined;
    const before=Boolean(entry&&index===0&&entry.check_in<days[index]);
    const after=Boolean(entry&&index===days.length-1&&entry.check_out>addDays(days[index],1));
    return {span,before,after,length:span==='single'||span==='start'?1:0};
  });
  let first=0;
  for(let index=0;index<runs.length;index++){
    const run=runs[index];
    if(run.span==='start')first=index;
    if(run.span==='end')runs[first].length=index-first+1;
  }
  return runs;
}

export function stayDates(start:string,end:string) {
  const short=(d:string)=>d.slice(-2)+'.'+d.slice(5,7)+(start.slice(0,4)===end.slice(0,4)?'':'.'+d.slice(2,4));
  return short(start)+' → '+short(end);
}

export const guestsFrom=(names:string)=>names.split(/\r?\n/).map(n=>n.trim()).filter(Boolean);
const key=(name:string)=>name.trim().toLocaleLowerCase('uk');
const shortDay=(day:string)=>day.slice(8)+'.'+day.slice(5,7);
export const nightLabel=(n:number)=>n+' '+({one:'ніч',few:'ночі',many:'ночей',other:'ночі',zero:'ночей',two:'ночі'}[uk.select(n)]);
const uk=new Intl.PluralRules('uk');

// The server checks the whole stay atomically. A month only covers its nights,
// not the date of departure. Only offer alternatives from complete ranges.
export function missingMonths(change:Change,months:string){
  const {check_in:start,check_out:end}=change;
  const n=stayNights(start,end);
  if(!n||n>370||!start||!end)return [];
  const loaded=months.split(','),extra=new Set<string>();
  for(let i=0;i<n;i++){
    const m=addDays(start,i).slice(0,7);
    if(!loaded.includes(m))extra.add(m);
  }
  return [...extra];
}

export function checkStay(calendar:Calendar,change:Change,guests:string[],complete:boolean) {
  const {check_in:start,check_out:end,room:number,id,sharing}=change;
  const room=calendar.rooms.find(r=>r.number===number);
  const nights=stayNights(start,end);
  const warnings={closed:false,reason:'',names:'',others:[] as Calendar['rooms'],shared:false};
  if(!start||!end||!nights||nights>370)return {...warnings,reason:'Виїзд має бути після заїзду. Максимум 370 ночей.'};
  if(!room)return {...warnings,reason:'Виберіть номер або будиночок.'};
  const names=new Set(guests.map(key));
  if(guests.some(v=>v.length>100))warnings.names='Ім’я гостя має містити до 100 символів.';
  else if(guests.length!==names.size)warnings.names='Одного гостя вказано двічі.';
  else if(guests.length>8)warnings.names='В одному бронюванні може бути до 8 гостей.';
  const overlaps=calendar.entries.filter(e=>(e.origin||e.id!==id)&&e.check_in<end&&e.check_out>start);
  const same=overlaps.filter(e=>e.room===number);
  const duplicate=overlaps.find(e=>!e.origin&&e.kind==='booking'&&e.guests.some(g=>names.has(key(g))));
  if(duplicate)warnings.names='Гість уже має бронювання на ці дати · '+roomLabel(calendar.rooms.find(r=>r.number===duplicate.room)||{number:duplicate.room})+'.';
  const stays=same.filter(e=>e.kind==='booking');
  const online=stays.find(e=>e.origin);
  warnings.closed=same.some(e=>e.kind==='closed');
  warnings.shared=stays.length>0;
  const blockedDate=(e:Entry)=>shortDay(e.check_in>start?e.check_in:start);
  const count=Math.max(guests.length,1);
  if(online)warnings.reason='На '+blockedDate(online)+' є онлайн-бронювання. Змініть номер або дати.';
  else if(count>room.capacity)warnings.reason='У цьому номері місць: '+room.capacity+'. Виберіть інший номер.';
  else if(stays.length){
    const existing=stays[0];
    if(stays.some(e=>e.sharing==='private'||e.sharing!==existing.sharing))
      warnings.reason='На ці дати є бронювання без можливості підселення.';
    else if(existing.sharing!==sharing)
      warnings.reason=existing.sharing==='women'?'Можна підселити лише жінок. Виберіть відповідний режим.':'Можна підселити лише чоловіків. Виберіть відповідний режим.';
    else for(let day=start;day<end;day=addDays(day,1)){
      const used=stays.reduce((s,e)=>s+(e.check_in<=day&&e.check_out>day?e.guests.length:0),0);
      if(used+count>room.capacity){warnings.reason='На '+shortDay(day)+' не вистачає місць у номері.';break;}
    }
  }
  if(complete&&(warnings.reason||warnings.closed)&&!duplicate){
    const occupied=new Set(overlaps.map(e=>e.room));
    warnings.others=calendar.rooms.filter(r=>r.number!==number&&!occupied.has(r.number)&&r.capacity>=count).slice(0,4);
  }
  return warnings;
}
