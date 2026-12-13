import { addDays, isoDate, moveMonth, normalizeChange, roomLabel, type Calendar, type Change, type Entry } from './types';
import { chooseVacantRoom, vacantRooms } from './availability';

export type PlanLine = { change:Change; before?:{room:number;checkIn:string;checkOut:string;guests:string[]} };
export type Plan = { lines:PlanLine[]; issues:string[] };
type Raw = Record<string,unknown>;
const textKey=(s:string)=>s.normalize('NFKC').trim().toLocaleLowerCase('uk').replace(/[’ʼ]/g,"'").replace(/\s+/g,' ');
const values=(v:unknown)=>Array.isArray(v)&&v.every(n=>typeof n==='string'&&n.trim().length>=2&&n.length<=100)?(v as string[]).map(n=>n.trim()):[];
const asRoom=(v:unknown)=>Number.isInteger(v)&&Number(v)>0?Number(v):undefined;
const mention=(n:string,s:string)=>textKey(s).includes(textKey(n));
const identity=(full:string,requested:string)=>textKey(full)===textKey(requested)||(!/\s/u.test(requested)&&textKey(full).split(' ')[0]===textKey(requested));
const before=(e:Entry)=>({room:e.room,checkIn:e.check_in,checkOut:e.check_out,guests:e.guests});

export const isBatchPrompt=(prompt:string)=>
  /(?:переброн|пересел|розсел|поміняй.{0,30}місц|обміняй|пакет|масов|список|встав.*таблиц|заповн.*(?:всі|номери)|(?:перенес|перенеси|перемісти).{0,50}(?:з номера|у номер|в номер))/iu.test(prompt)
  ||prompt.split('\n').filter(s=>s.trim()).length>=3;

export function planningWindow(month:string,rows:Raw[]) {
  const starts=[month+'-01'], ends=[moveMonth(month,1)+'-01'];
  for(const r of rows){
    for(const d of [r.source_day,r.check_in,r.check_out])if(isoDate(d)){
      starts.push(d);ends.push(addDays(d,1));
    }
  }
  const start=starts.sort()[0],end=ends.sort().at(-1)!;
  return end<=addDays(start,370)?{start,end}:null;
}

export function buildPlan(raw:Raw[],calendar:Calendar,month:string,source:string,photo:boolean):Plan {
  const lines:PlanLine[]=[];
  const issues:string[]=[];
  const pending:{n:number,values:Record<string,unknown>}[]=[];
  const touched=new Set<string>();
  const fail=(n:number,why:string)=>issues.push(`Рядок ${n}. ${why}`);
  const rooms=new Map(calendar.rooms.map(r=>[r.number,r]));
  function add(n:number,v:Record<string,unknown>,old?:Entry) {
    const change=normalizeChange(v);
    if(!change)return fail(n,'Перевірте точні дати, номер та гостей.');
    if(change.room!==undefined&&!rooms.has(change.room))return fail(n,'Такого номера в вибраному готелі немає.');
    if(change.room!==undefined&&(change.guests?.length||0)>rooms.get(change.room)!.capacity)
      return fail(n,`У ${roomLabel(rooms.get(change.room)!)} не вистачає місць.`);
    lines.push({change,before:old?before(old):undefined});
  }
  for(const [i,r] of raw.entries()){
    const n=i+1,kind=r.kind;
    if(r.issue){fail(n,String(r.issue).slice(0,200));continue;}
    if(kind==='new') {
      const names=values(r.guests);
      if(!names.length||(!photo&&names.some(name=>!mention(name,source)))){fail(n,'Не вдалося точно прочитати всіх гостей.');continue;}
      const fields={action:'book',room:asRoom(r.room),check_in:r.check_in,check_out:r.check_out,guests:names,sharing:r.sharing==='women'||r.sharing==='men'?r.sharing:'private',note:typeof r.note==='string'?r.note:''};
      if(isoDate(fields.check_in)&&isoDate(fields.check_out)&&!fields.room&&r.auto_room===true) pending.push({n,values:fields});
      else add(n,fields);
      continue;
    }
    if(kind!=='move'&&kind!=='cancel'){fail(n,'Потрібно уточнити дію для цього запису.');continue;}
    const keys=values(r.guests);
    if(!keys.length||(!photo&&keys.some(name=>!mention(name,source)))){fail(n,'Укажіть прізвище або повне ім’я гостя.');continue;}
    const sourceRoom=asRoom(r.source_room),day=isoDate(r.source_day)?r.source_day:null;
    const matches=calendar.entries.filter(e=>e.kind==='booking'&&!e.origin&&
      (!sourceRoom||e.room===sourceRoom)&&keys.every(k=>e.guests.some(g=>identity(g,k)))&&
      (day?e.check_in<=day&&e.check_out>day:e.check_in<moveMonth(month,1)+'-01'&&e.check_out>month+'-01'));
    if(matches.length!==1){fail(n,matches.length?'Знайшов кілька бронювань з таким іменем. Додайте номер або дату.':'Не знайшов однозначного внутрішнього бронювання.');continue;}
    const old=matches[0];
    if(touched.has(old.id)){fail(n,'Це бронювання вже є в плані. Уточніть, кого й куди перемістити.');continue;}
    const selected=old.guests.filter(g=>keys.some(k=>identity(g,k)));
    if(!selected.length||selected.length>keys.length){fail(n,'У номері є кілька гостей з таким прізвищем. Укажіть повні імена.');continue;}
    if(kind==='cancel'&&selected.length!==old.guests.length&&!r.whole_booking){
      fail(n,'Для скасування цілого бронювання підтвердьте всіх гостей або весь запис.');continue;
    }
    const outRoom=asRoom(r.room);
    const span={check_in:r.check_in??old.check_in,check_out:r.check_out??old.check_out};
    const edit={action:'edit',id:old.id,version:old.version,room:old.room,check_in:old.check_in,check_out:old.check_out,guests:old.guests,sharing:old.sharing,note:old.note};
    let beforeLen=lines.length;
    if(kind==='cancel')add(n,{action:'cancel',id:old.id,version:old.version},old);
    else if(!outRoom&&r.check_in==null&&r.check_out==null){fail(n,'Додайте новий номер або точні дати.');continue;}
    else if(selected.length===old.guests.length||r.whole_booking===true){
      add(n,{...edit,room:outRoom??old.room,...span},old);
    }else{
      const rest=old.guests.filter(g=>!selected.includes(g));
      add(n,{...edit,guests:rest},old);
      add(n,{action:'book',room:outRoom??old.room,...span,guests:selected,sharing:old.sharing,note:old.note});
      if(lines.length!==beforeLen+2)lines.splice(beforeLen);
    }
    if(lines.length>beforeLen)touched.add(old.id);
  }
  // Assign only explicitly requested automatic placements. Reserve fixed final destinations first.
  const occupancy=calendar.entries.filter(e=>!touched.has(e.id));
  const place=(change:Change)=>{
    if(change.action==='cancel'||!change.room||!change.check_in||!change.check_out)return;
    occupancy.push({id:'new',room:change.room,check_in:change.check_in,check_out:change.check_out,kind:'booking',guests:[],note:'',sharing:'private',version:1});
  };
  for(const line of lines)place(line.change);
  for(const p of pending.sort((a,b)=>(b.values.guests as string[]).length-(a.values.guests as string[]).length||a.n-b.n)){
    const start=p.values.check_in as string,end=p.values.check_out as string, guests=(p.values.guests as string[]).length;
    const chosen=chooseVacantRoom(vacantRooms({...calendar,entries:occupancy},{start,end},guests),guests);
    if(!chosen){fail(p.n,'Не знайдено повністю вільного номера потрібної місткості.');continue;}
    const last=lines.length;
    add(p.n,{...p.values,room:chosen.number});
    if(lines.length>last)place(lines[last].change);
  }
  if(lines.length>30)return {lines:[],issues:['План має більше 30 змін. Розділіть запит на менші групи.']};
  return {lines,issues};
}
