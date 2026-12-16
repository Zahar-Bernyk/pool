import type { Calendar, Entry, Room } from './types';
import { isClearlyOutsideHotel } from './ai-scope';

export function recentCommands(body:Record<string,unknown>):string[] {
  const data=Array.isArray(body.history)?body.history.slice(-4):[body.previous];
  const commands:string[]=[];
  let remaining=3000;
  for(const raw of data.reverse()){
    if(typeof raw!=='string')break;
    const turn=raw.trim();
    if(!turn||turn.length>remaining||isClearlyOutsideHotel(turn))break;
    commands.unshift(turn);
    remaining-=turn.length;
  }
  return commands;
}

export const nameWords=(s:string):string[]=>s.normalize('NFC').toLocaleLowerCase('uk')
  .replace(/[’ʼ‘\x60]/gu,"'").match(/[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*/gu)??[];

// Generate only grammatical variants of the stored word. Never use a fuzzy
// substring or edit distance to select a guest for a write.
export function sameWord(stored:string,spoken:string) {
  if(stored===spoken)return true;
  if(stored.length<4||!/^['а-яіїєґ-]+$/u.test(stored))return false;
  const stem=stored.slice(0,-1);
  if(stored.endsWith('ий'))return ['ого','ому','им','ім'].some(s=>stored.slice(0,-2)+s===spoken);
  if(stored.endsWith('а'))return ['у','и','і','ою'].some(s=>stem+s===spoken);
  if(stored.endsWith('я'))return ['ю','і','ї','ею','єю'].some(s=>stem+s===spoken);
  if(stored.endsWith('о'))return ['а','ом','у','ові'].some(s=>stem+s===spoken);
  if(/[йь]$/u.test(stored))return ['я','ю','ем','єм','єві','еві'].some(s=>stem+s===spoken);
  return /[бвгґджзклмнпрстфхцчшщ]$/u.test(stored)&&['а','у','ом','ем','ові'].some(s=>stored+s===spoken);
}
export function containsName(words:string[],parts:string[]) {
  const unused=words.slice();
  return parts.length>0&&parts.every(p=>{
    const i=unused.findIndex(w=>sameWord(w,p));
    if(i<0)return false;
    unused.splice(i,1);
    return true;
  });
}
export function guestIdentity(full:string,requested:string) {
  const words=nameWords(full), parts=nameWords(requested);
  return parts.length===1?!!words[0]&&sameWord(words[0],parts[0]):containsName(words,parts);
}
export function mentionsGuest(full:string,text:string) {
  const surname=nameWords(full)[0];
  return !!surname&&surname.length>=2&&nameWords(text).some(w=>sameWord(surname,w));
}
export function numberedRoom(number:number,text:string) {
  return new RegExp('(?:№\\s*|(?:^|[^\\p{L}])номер(?:і|а|у|ом)?\\s+|(?:^|[^\\d.])(?='+number+'(?:-?(?:й|му|го))?\\s+номер))'+number+'(?!\\d|[./]\\d)','iu').test(text);
}
export const onDay=(e:Entry,d:string)=>e.check_in<=d&&e.check_out>d;
export const stayLabel=(e:Entry)=>{
  const short=(s:string)=>s.slice(8)+'.'+s.slice(5,7);
  return '№'+e.room+' ('+short(e.check_in)+' → '+short(e.check_out)+')';
};
export const chooseStay=(entries:Entry[])=>'Яке бронювання маєте на увазі? '+entries.slice(0,5).map(stayLabel).join(', ')+'. Уточніть номер або ім’я гостя.';

export function transferIssue(entry:Entry,room:number,calendar:Calendar) {
  const unit=calendar.rooms.find(r=>r.number===room);
  if(!unit)return 'У вибраному готелі немає такого номера. Куди переселити гостя?';
  if(room===entry.room)return 'Це бронювання вже в №'+room+'.';
  const others=calendar.entries.filter(e=>e.room===room&&e.id!==entry.id&&e.check_in<entry.check_out&&entry.check_in<e.check_out);
  if(others.some(e=>e.origin==='web'))return 'У №'+room+' є онлайн-бронювання. Виберіть інший номер.';
  if(others.some(e=>e.kind==='closed'))return '№'+room+' закритий на частину проживання. Виберіть інший номер або перевірте закриття.';
  if(others.some(e=>entry.sharing==='private'||entry.sharing!==e.sharing))
    return 'У №'+room+' ці бронювання не дозволяють спільне проживання. Перевірте умови підселення або виберіть інший номер.';
  const days=new Set([entry.check_in,...others.map(e=>e.check_in).filter(d=>d>entry.check_in)]);
  for(const d of days){
    const count=others.reduce((sum,e)=>sum+(onDay(e,d)?e.guests.length:0),entry.guests.length);
    if(count>unit.capacity)return 'У №'+room+' замало місць на '+d.slice(8)+'.'+d.slice(5,7)+'. Виберіть інший номер.';
  }
}

// Fast path for a single, explicit room correction. Leave compound actions,
// changes to dates, group splits and less specific requests to the planner.
export function detectTransfer(text:string,calendar:Calendar,selectedDay?:string):{entry:Entry;room:number}|{question:string}|undefined {
  const t=text.toLocaleLowerCase('uk').replace(/\s+/gu,' ').trim();
  const correction=/мав|мала|мали|замість|фактично|насправді/u.test(t)&&/прожива|живе|мешка|засел/u.test(t);
  const command=/(?:пересел|підсел|перенес|перенос|переміст|переброн|перевед|перевест|переведи|зміни (?:кімнату|номер))/u.test(t);
  if(!correction&&!command)return;
  if(/(?:^| )(?:не (?:пер|змі|підс|зараз)|чи |якщо )/u.test(t))
    return {question:'Не готую переселення. Якщо потрібна зміна, вкажіть гостя і новий номер.'};
  if(/(?:скасу|обмін|місцями|продовж|подовж|скороти|зміни дати|додай|будиноч|відкри|закри|сьогодні|завтра|вчора|вихідн|тижн|на \d+ (?:ніч|дн)|\d[./-]\d|\d+\s+(?:січ|лют|берез|квіт|трав|черв|лип|серп|верес|жовт|листоп|груд)|(?:не|чи|якщо) (?:пер|змі|підс)|\?)/u.test(t))return;
  const references=Array.from(t.matchAll(/(?:^|[^\p{L}\d])(?:(з|із|зі|до|в|у|на) )?(?:номер(?:і|у|а|ом)? ?|№ ?)?(\d{1,4})(?:-?(?:й|му|го))?(?: номер(?:і|у|а|ом)?)?(?![\p{L}\d])/gu));
  if(!references.length||references.some(m=>!m[1]&&!/номер|№/u.test(m[0])))return;
  const numbers=[...new Set(references.map(m=>+m[2]))];
  if(numbers.length>2)return;
  const from=references.find(m=>['з','із','зі'].includes(m[1]));
  const source=from?+from[2]:(correction||/у \d+ номері|в \d+ номері/u.test(t))&&numbers.length===2?numbers[0]:undefined;
  const room=numbers.find(n=>n!==source);
  if(!room||(!source&&numbers.length!==1)||(!source&&!references.some(m=>['до','в','у','на'].includes(m[1]))))return;
  if(correction&&(!source||!/(?:вільн|змін|звільн|перенес|пересел|виправ|поправ)/u.test(t)))return;
  const split=t.split(/(?:разом|спільно) (?:із|з|зі) /u);
  const subject=split[0];
  if(/(?:^| )(?:або|та|і|й|не|ні|усіх|обох|всіх|групу|чи|якщо)(?: |$)|[+;]/u.test(subject))
    return {question:'Уточніть, кого саме переселити. Для кількох записів скористайтеся груповим переселенням.'};
  const candidates=calendar.entries.filter(e=>e.kind==='booking'&&!e.origin&&(!source||e.room===source)
    &&e.guests.some(g=>mentionsGuest(g,subject)));
  if(!candidates.length){
    if(source)return {question:'У №'+source+' не знайшов внутрішнього бронювання за цим прізвищем. Уточніть гостя або попередній номер.'};
    return;
  }
  // Don't resolve an incorrect first name to a different person sharing a surname.
  const words=nameWords(subject);
  const matches=candidates.filter(e=>e.guests.some(g=>{
    const [surname,first]=nameWords(g);
    return surname&&words.some((w,i)=>{
      if(!sameWord(surname,w))return false;
      if(!first)return true;
      const next=words[i+1],prev=words[i-1];
      if(sameWord(first,prev))return true;
      if(prev&&!/^(?:пересел\p{L}*|переміст\p{L}*|перевед\p{L}*|перенес\p{L}*|підсел\p{L}*|переброн\p{L}*|гостя|гостю|номер\p{L}*|брон\p{L}*|для|пана|пані|будь|ласка)$/u.test(prev))return false;
      if(sameWord(first,next)){
        const third=words[i+2],patronymic=nameWords(g)[2];
        return !third||!/(?:вич|вича|вичу|вичем|вна|вну|вни|вною)$/u.test(third)||!!patronymic&&sameWord(patronymic,third);
      }
      return !words[i+1]||/^(?:до|на|у|в|з|із|зі|за|який|яка|які|мав|мала|був|була|проживає|номер|переселити|пересели|та|і)$/u.test(words[i+1]);
    });
  }));
  if(!matches.length)return {question:'Ім’я не збігається із записом. Перевірте, кого переселити з '+candidates.slice(0,3).map(stayLabel).join(', ')+'.'};
  const current=selectedDay&&/(?:проживає|живе|мешкає|тепер|зараз|нині)/u.test(t);
  const found=current?matches.filter(e=>onDay(e,selectedDay)):matches;
  if(!found.length)return {question:'На вибраний день цей гість не проживає тут. Ви мали на увазі '+matches.slice(0,3).map(stayLabel).join(', ')+'?'};
  if(found.length!==1)return {question:chooseStay(found)};
  const entry=found[0];
  if(entry.guests.length!==1)return;
  const problem=transferIssue(entry,room,calendar);
  if(problem)return {question:problem};
  if(split[1]){
    const occupants=calendar.entries.filter(e=>!e.origin&&e.room===room&&e.check_in<entry.check_out&&entry.check_in<e.check_out);
    const companion=nameWords(split[1].split(/[.,!]/u)[0]).slice(0,2).join(' ');
    if(!occupants.some(e=>e.guests.some(g=>guestIdentity(g,companion))))
      return {question:'Знайшов бронювання '+stayLabel(entry)+', але ім’я сусіда не збігається із записами в №'+room+'. Перевірте номер. Якщо він правильний, напишіть «Так, у №'+room+'».'};
  }
  return {entry,room};
}

// NFC preserves the room prefix №. NFKC expands it to the Latin letters No.
const normalize=(a:string)=>a.normalize('NFC').toLocaleLowerCase('uk').replace(/[’ʼ]/g,"'");
const escapePattern=(a:string)=>a.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function unitPattern(name:string) {
  const title=normalize(name.trim()).replace(/\s+/gu,' ');
  if(!title) return null;
  const numbered=title.match(/^будиночок (\d+)$/u);
  const pattern=numbered?`будиноч(?:ок|ка|ку|ком)\\s*№?\\s*${numbered[1]}`:
    title.endsWith('кий')?`${escapePattern(title.slice(0,-2))}(?:ий|ого|ому|им|ім)`:escapePattern(title);
  return new RegExp(`(?:^|[^\\p{L}0-9])${pattern}(?:$|[^\\p{L}0-9])`,'u');
}

export function mentionsRoom(room:Room,text:string) {
  const named=room.display_name?.split('/').some(name=>unitPattern(name)?.test(normalize(text)));
  return Boolean(named)||(!room.display_name&&numberedRoom(room.number,text));
}

export const hasDateHint=(text:string)=>/(?:\d[./-]\d|\d{1,2}\s*(?:січ|лют|бер|квіт|трав|черв|лип|серп|вер|жовт|лис|груд)|(?:^|\s)(?:на|до|від|по|з)\s+(?:0?[1-9]|[12]\d|3[01])(?:-?го)?(?![\d]|\s*номер)|сьогодні|зараз|завтра|вчора|вихідн|тижн|січн|лют[ои]|берез|квітн|травн|червн|липн|серпн|верес|жовтн|листопад|грудн|понеділ|вівтор|серед[иуа]|четвер|п[’ʼ']?ятниц|субот|неділ|діб|днів|ніч|ноч[іе])/iu.test(text);

// A second, explicit room choice can resolve an unmatched companion. Never
// reuse a prior proposal or assume approval to save. Check occupancy anew.
export function confirmedTransfer(prompt:string,history:string[],calendar:Calendar,day?:string) {
  const answer=prompt.match(/^так,?\s+(?:у|в)\s+(?:номер\s*|№\s*)?(\d{1,4})[.!]?$/iu);
  const parts=history.at(-1)?.split(/(?:разом|спільно) (?:із|з|зі) /iu);
  if(!answer||parts?.length!==2)return;
  const resolved=detectTransfer(parts[0]+' виправ',calendar,day);
  if(resolved&&('question' in resolved||resolved.room===Number(answer[1])))return resolved;
}
