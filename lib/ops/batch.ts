import { addDays, isoDate, moveMonth, normalizeChange, roomLabel, type Calendar, type Change, type Entry } from './types';
import { chooseVacantRoom, vacantRooms } from './availability';
import { containsName, guestIdentity, onDay } from './matching';

export type PlanLine = { change:Change; before?:{room:number;checkIn:string;checkOut:string;guests:string[]} };
export type Plan = { lines:PlanLine[]; issues:string[] };
type Raw = Record<string,unknown>;
const textKey=(s:string)=>s.normalize('NFKC').trim().toLocaleLowerCase('uk').replace(/[’ʼ]/g,"'").replace(/\s+/g,' ');
const values=(v:unknown)=>Array.isArray(v)&&v.every(n=>typeof n==='string'&&n.trim().length>=2&&n.length<=100)?(v as string[]).map(n=>n.trim()):[];
const asRoom=(v:unknown)=>Number.isInteger(v)&&Number(v)>0?Number(v):undefined;
const words=(s:string):string[]=>textKey(s).match(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*|[^\s]/gu)??[];
// A source name may be inflected. Require the full phrase so a model can't add
// a first name when the operator supplied only a surname, or match a prefix.
function groundedName(key:string,source:string[],inflected:boolean) {
  const name=words(key);
  if(!name.length||name.length>source.length)return false;
  return source.some((_,i)=>{
    if(i+name.length>source.length)return false;
    const span=source.slice(i,i+name.length);
    return name.every((word,j)=>word===span[j]) || (inflected&&containsName(name,span));
  });
}
const before=(e:Entry)=>({room:e.room,checkIn:e.check_in,checkOut:e.check_out,guests:e.guests});

export function isBatchPrompt(prompt:string) {
  if(prompt.split('\n').filter(s=>s.trim()).length>=3)return true;
  // A request to see a list is not an instruction to import a list of guests.
  if(/^(?:(?:покаж\p{L}*|дай|надай|перевір\p{L}*|вивед\p{L}*|знайд\p{L}*)\s+)?список\s+(?:(?:всіх|усіх|активних)\s+)?(?:брон|номер|гост|заїзд|виїзд|вільн|зайнят)/iu.test(prompt.trim()))return false;
  return /(?:переброн|пересел|розсел|поміняй.{0,30}місц|обміняй|пакет|масов|список|встав.*таблиц|заповн.*(?:всі|номери)|(?:перенес|перенеси|перемісти).{0,50}(?:з номера|у номер|в номер))/iu.test(prompt);
}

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

export function buildPlan(raw:Raw[],calendar:Calendar,month:string,source:string,photo:boolean,selectedDay?:string):Plan {
  const lines:PlanLine[]=[];
  const issues:string[]=[];
  const pending:{n:number,values:Record<string,unknown>}[]=[];
  const touched=new Set<string>();
  const fail=(n:number,why:string)=>issues.push(`Рядок ${n}. ${why}`);
  const rooms=new Map(calendar.rooms.map(r=>[r.number,r]));
  const sourceWords=words(source);
  const dateLabel=(date:string)=>date.slice(8)+'.'+date.slice(5,7);
  const choices=(matches:Entry[])=>matches.slice(0,4).map(e=>{
    const room=rooms.get(e.room);
    return (room?roomLabel(room):'№'+e.room)+' ('+dateLabel(e.check_in)+' - '+dateLabel(e.check_out)+')';
  }).join(', ');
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
      if(!names.length||(!photo&&names.some(name=>!groundedName(name,sourceWords,false)))){fail(n,'Не вдалося точно прочитати всіх гостей.');continue;}
      const fields={action:'book',room:asRoom(r.room),check_in:r.check_in,check_out:r.check_out,guests:names,sharing:r.sharing==='women'||r.sharing==='men'?r.sharing:'private',note:typeof r.note==='string'?r.note:''};
      if(isoDate(fields.check_in)&&isoDate(fields.check_out)&&!fields.room&&r.auto_room===true) pending.push({n,values:fields});
      else add(n,fields);
      continue;
    }
    if(kind!=='move'&&kind!=='cancel'){fail(n,'Потрібно уточнити дію для цього запису.');continue;}
    const keys=values(r.guests);
    if(!keys.length||((!photo||kind==='cancel')&&keys.some(name=>!groundedName(name,sourceWords,true)))){fail(n,'Укажіть прізвище або повне ім’я гостя.');continue;}
    if(r.source_day!=null&&!isoDate(r.source_day)){fail(n,'Уточніть день проживання, за яким шукати запис.');continue;}
    const sourceRoom=asRoom(r.source_room),day=isoDate(r.source_day)?r.source_day:null;
    if((r.source_room!=null&&!sourceRoom)||(r.room!=null&&!asRoom(r.room))){fail(n,'Уточніть номер кімнати.');continue;}
    const matches=calendar.entries.filter(e=>e.kind==='booking'&&!e.origin&&
      (!sourceRoom||e.room===sourceRoom)&&keys.every(k=>e.guests.some(g=>guestIdentity(g,k)))&&
      (day?e.check_in<=day&&e.check_out>day:e.check_in<moveMonth(month,1)+'-01'&&e.check_out>month+'-01'));
    // The highlighted day disambiguates a current stay only. It must never
    // overwrite existing dates, or choose a cancellation or an unrelated stay.
    const useActive=!day&&kind==='move'&&!photo&&selectedDay&&selectedDay.startsWith(month)
      &&/(?:зараз|нині|тепер|поточн|проживає|живе|мешкає|на обран[уи])/iu.test(source)
      &&!/(?:майбутн|минул|попередн|наступн|вчора|завтра)/iu.test(source);
    const candidates=useActive&&selectedDay?matches.filter(e=>onDay(e,selectedDay)):matches;
    if(candidates.length!==1){
      const options=candidates.length?candidates:matches;
      fail(n,options.length?(options.length>1?'Знайшов кілька бронювань. ':'На обраний день немає збігу. ')+choices(options)+'. Уточніть кімнату або день проживання.'
        :'Не знайшов такого внутрішнього бронювання. Перевірте прізвище чи початковий номер.');
      continue;
    }
    const old=candidates[0];
    if(touched.has(old.id)){fail(n,'Це бронювання вже є в плані. Уточніть, кого й куди перемістити.');continue;}
    const selected=old.guests.filter(g=>keys.some(k=>guestIdentity(g,k)));
    if(selected.length!==keys.length||keys.some(k=>old.guests.filter(g=>guestIdentity(g,k)).length!==1)){
      fail(n,'У номері є кілька гостей з таким прізвищем. Укажіть повні імена.');continue;
    }
    if(kind==='cancel'&&selected.length!==old.guests.length&&!r.whole_booking){
      fail(n,'Для скасування цілого бронювання підтвердьте всіх гостей або весь запис.');continue;
    }
    const outRoom=asRoom(r.room);
    const span={check_in:r.check_in??old.check_in,check_out:r.check_out??old.check_out};
    const edit={action:'edit',id:old.id,version:old.version,room:old.room,check_in:old.check_in,check_out:old.check_out,guests:old.guests,sharing:old.sharing,note:old.note};
    let beforeLen=lines.length;
    if(kind==='cancel')add(n,{action:'cancel',id:old.id,version:old.version},old);
    else if(!outRoom&&r.check_in==null&&r.check_out==null){fail(n,'Знайшов '+choices([old])+'. У який номер переселити гостя?');continue;}
    else if((outRoom??old.room)===old.room&&span.check_in===old.check_in&&span.check_out===old.check_out){
      fail(n,'Це бронювання вже є в '+choices([old])+'. Зміни не потрібні.');continue;
    }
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
