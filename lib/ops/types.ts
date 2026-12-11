export type Hotel = 'manor' | 'opal';
export const bookingBoardTitle='Бронювання Номерів';
export const withoutLongDashes=(text:string)=>text.replace(/[ \t]*[\u2012-\u2015]+[ \t]*/gu,' - ');
export type OpsRole = 'viewer' | 'editor';
export const isOpsRole = (v:unknown):v is OpsRole => v==='viewer' || v==='editor';
export type Sharing = 'private' | 'women' | 'men';
export type Action = 'book' | 'edit' | 'cancel' | 'close' | 'open';
export type Room = { hotel: Hotel; number: number; description: string; capacity: number; display_name?: string | null };
export const roomLabel=(room:Pick<Room,'number'|'display_name'>)=>room.display_name||`№${room.number}`;
export function roomLayout(room:Room) {
  const prefix=room.display_name?`${room.display_name} · `:'';
  return prefix&&room.description.startsWith(prefix)?room.description.slice(prefix.length):room.description;
}
export type Entry = {
  id: string; room: number; check_in: string; check_out: string;
  kind: 'booking' | 'closed'; origin?: 'web'; guests: string[]; note: string; sharing: Sharing; version: number;
};
export type Change = {
  action: Action; room?: number; check_in?: string; check_out?: string; guests?: string[];
  sharing?: Sharing; note?: string; reopen?: boolean; id?: string; version?: number;
};
export type Calendar = { rooms: Room[]; entries: Entry[]; aiEnabled: boolean };

export const hotelNames: Record<Hotel, string> = {manor: 'Підгорецький Маєток',opal: 'Опал'};
export const actionLabel: Record<Action, string> = {book:'Додати бронювання',edit:'Змінити бронювання',cancel:'Скасувати бронювання',close:'Закрити номер',open:'Відкрити номер'};
export const sharingLabel: Record<Sharing, string> = {private:'Окремо, без підселення',women:'Можна підселити жінок',men:'Можна підселити чоловіків'};
export const isHotel = (v: unknown): v is Hotel => v==='manor' || v==='opal';
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function isoDate(v: unknown): v is string {
  if(typeof v!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v<'2020-01-01' || v>'2100-01-01') return false;
  const d=new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0,10)===v;
}
export function todayKyiv(): string {
  const p = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  return ['year','month','day'].map(k=>p.find(x=>x.type===k)?.value).join('-');
}
export function addDays(day: string, n: number) {
  return new Date(+new Date(`${day}T00:00:00Z`)+n*86400000).toISOString().slice(0,10);
}
export function moveMonth(month: string, n: number) {
  const [y,m] = month.split('-').map(Number);
  return new Date(Date.UTC(y,m-1+n,1)).toISOString().slice(0,7);
}
export const monthValid = (v: unknown): v is string => typeof v==='string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v);

export function normalizeChange(v: unknown): Change | null {
  if (!v || typeof v!=='object' || Array.isArray(v)) return null;
  const o=v as Record<string,unknown>;
  const action=o.action as Action;
  if (!['book','edit','cancel','close','open'].includes(action)) return null;
  const out:Change={action};
  if(action==='edit'||action==='cancel') {
    if(typeof o.id!=='string'||!uuidPattern.test(o.id)||!Number.isInteger(o.version)||Number(o.version)<1) return null;
    out.id=o.id;out.version=Number(o.version);
  }
  if(action==='cancel') return out;
  if (!Number.isInteger(o.room)||Number(o.room)<1||Number(o.room)>9999||!isoDate(o.check_in)||!isoDate(o.check_out)||o.check_in>=o.check_out||addDays(o.check_in,370)<o.check_out) return null;
  out.room=Number(o.room);out.check_in=o.check_in;out.check_out=o.check_out;
  if(action==='book'||action==='edit') {
    if(!Array.isArray(o.guests)||o.guests.length<1||o.guests.length>8||o.guests.some(s=>typeof s!=='string'||s.trim().length<2||s.trim().length>100)) return null;
    out.guests=o.guests.map(s=>(s as string).trim());
    if(new Set(out.guests.map(s=>s.toLocaleLowerCase('uk'))).size!==out.guests.length) return null;
    if(o.sharing!=='private'&&o.sharing!=='women'&&o.sharing!=='men') return null;
    out.sharing=o.sharing;out.reopen=o.reopen===true;
  }
  if(action!=='open') {
    if(typeof o.note==='string'&&o.note.length>1000) return null;
    out.note=typeof o.note==='string'?o.note.trim():'';
  }
  return out;
}
