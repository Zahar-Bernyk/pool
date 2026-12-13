import {addDays,hotelNames,isoDate,roomLabel,type Calendar,type Room,type Hotel} from './types';

const short = new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
export const formatOpsDate=(date:string)=>short.format(new Date(date+'T12:00:00Z'));
export const maxAssistantNights=92;
export type OpsDateRange={start:string;end:string};

export function assistantRange(start:unknown,end:unknown):OpsDateRange|null {
  return isoDate(start)&&isoDate(end)&&start<end&&end<=addDays(start,maxAssistantNights)?{start,end}:null;
}

// Only fully vacant rooms are listed. Shared spots are separate from
// whole-room availability and are still checked by the booking RPC.
export function vacantRooms(calendar:Calendar,range:OpsDateRange,guests=1,include?:ReadonlySet<number>) {
  const busy = new Set(calendar.entries.filter(e=>e.check_in<range.end&&e.check_out>range.start).map(e=>e.room));
  return calendar.rooms.filter(r=>r.capacity>=guests&&!busy.has(r.number)&&(!include||include.has(r.number)));
}

export function availabilityReply(hotel:Hotel,calendar:Calendar,range:OpsDateRange,guests=1,include?:ReadonlySet<number>) {
  const rooms=vacantRooms(calendar,range,guests,include),header=`${hotelNames[hotel]}. Заїзд ${formatOpsDate(range.start)}, виїзд ${formatOpsDate(range.end)}.`;
  if(!rooms.length)return `${header}\nНемає повністю вільних номерів або будиночків для запитаних дат і місткості.`;
  const labels=rooms.map(r=>`${roomLabel(r)} (${r.capacity} місц.)`).join(', ');
  return `${header}\nПовністю вільні${guests>1?` для ${guests} ос.`:''}: ${labels}.`;
}

export function movementsReply(hotel:Hotel,calendar:Calendar,range:OpsDateRange,mode:'arrivals'|'departures'|'movements',include?:ReadonlySet<number>) {
  const rows=calendar.entries.filter(e=>e.kind==='booking'&&(!include||include.has(e.room)));
  const inRange=(d:string)=>d>=range.start&&d<range.end;
  const rooms=new Map(calendar.rooms.map(r=>[r.number,r]));
  const header=range.end===addDays(range.start,1)?formatOpsDate(range.start):`${formatOpsDate(range.start)} – ${formatOpsDate(addDays(range.end,-1))}`;
  const summary=(which:'check_in'|'check_out',label:string)=>{
    const matching=rows.filter(r=>inRange(r[which]));
    const groups=new Map<string, {date:string;room:number;count:number}>();
    for(const e of matching){
      const k=`${e[which]}:${e.room}`;
      const group=groups.get(k);
      if(group)group.count++;
      else groups.set(k,{date:e[which],room:e.room,count:1});
    }
    const ordered=[...groups.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.room-b.room);
    const labels=ordered.slice(0,20).map(({date,room,count})=>`${date.slice(8)}.${date.slice(5,7)} ${roomLabel(rooms.get(room)||{number:room})}${count>1?` (×${count})`:''}`);
    return `${label} (${matching.length}): ${labels.length?labels.join(', '):'немає'}${ordered.length>20?`; ще ${ordered.length-20} позицій дивіться в календарі`:''}.`;
  };
  return [`${hotelNames[hotel]}. ${header}.`,...(mode==='departures'?[]:[summary('check_in','Заїзди')]),...(mode==='arrivals'?[]:[summary('check_out','Виїзди')])].join('\n');
}

export function chooseVacantRoom(rooms:Room[],guests:number) {
  return rooms.filter(r=>r.capacity>=guests).sort((a,b)=>a.capacity-b.capacity||a.number-b.number)[0];
}
