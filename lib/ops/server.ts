import 'server-only';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { addDays, moveMonth, type Calendar, type Entry, type Hotel } from './types';
import { hasOpsPin, opsHostAllowed, opsPinConfigured } from './pin';

export async function getOpsStaff() {
  if(!opsHostAllowed()) return null;
  const emails = (process.env.OPS_ADMIN_EMAILS || process.env.ADMIN_EMAILS || '').split(',').map(e=>e.trim().toLowerCase()).filter(Boolean);
  if (!emails.length) return null;
  const {data:{user}} = await createClient().auth.getUser();
  if(!user?.email || !emails.includes(user.email.toLowerCase())) return null;
  return user;
}
export async function getOpsUser() {
  if(!opsPinConfigured()) return null;
  const user=await getOpsStaff();
  return user&&hasOpsPin(user.id)?user:null;
}
export function opsJson(data: unknown,status=200) {
  return NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'}});
}
export async function opsInput(req:Request,maxBytes=24576):Promise<Record<string,unknown>|null> {
  const origin=req.headers.get('origin');
  const host=req.headers.get('host');
  try {
    if(!origin || !host || new URL(origin).host!==host || req.headers.get('sec-fetch-site')==='cross-site') return null;
    if(!req.headers.get('content-type')?.startsWith('application/json')) return null;
    if(Number(req.headers.get('content-length')||0)>maxBytes) return null;
    const s=await req.text();
    if(new TextEncoder().encode(s).length>maxBytes) return null;
    const v=JSON.parse(s);
    return v&&typeof v==='object'&&!Array.isArray(v)?v:null;
  } catch { return null; }
}

export async function loadCalendar(hotel:Hotel,month:string): Promise<Calendar> {
  const start=`${month}-01`,end=`${moveMonth(month,1)}-01`;
  const db=createAdminClient();
  const [catalog,stays,web,webClosed]=await Promise.all([
    db.from('ops_rooms').select('hotel,number,description,capacity').eq('hotel',hotel).order('number'),
    db.from('ops_entries').select('id,room,check_in,check_out,kind,guests,note,sharing,version').eq('hotel',hotel).eq('status','active').lt('check_in',end).gt('check_out',start).order('check_in'),
    hotel==='manor'?db.from('room_bookings').select('id,room,check_in,check_out').eq('status','active').lt('check_in',end).gt('check_out',start):null,
    hotel==='manor'?db.from('room_closures').select('id,room,start_date,end_date,weekdays').lt('start_date',end).gte('end_date',start):null
  ]);
  if(catalog.error||stays.error||web?.error||webClosed?.error) throw new Error('OPS_READ');
  const rooms=catalog.data||[];
  const webBookings:Entry[]=(web?.data||[]).map(r=>({
    id:r.id,room:r.room,check_in:r.check_in,check_out:r.check_out,kind:'booking',origin:'web',guests:['Веб-бронювання'],note:'Змінюється у панелі онлайн-бронювань.',sharing:'private',version:0
  }));
  const externalClosures:Entry[]=[];
  for(const c of webClosed?.data||[]) {
    const lo=c.start_date>start?c.start_date:start;
    const hi=c.end_date<end?c.end_date:addDays(end,-1);
    for(let d=lo;d<=hi;d=addDays(d,1)){
      if(c.weekdays?.length && !c.weekdays.includes(new Date(d+'T00:00:00Z').getUTCDay())) continue;
      for(const room of c.room===null?rooms.map(r=>r.number):[c.room]) externalClosures.push({id:`${c.id}:${room}:${d}`,room,check_in:d,check_out:addDays(d,1),kind:'closed',origin:'web',guests:[],note:'Закриття з онлайн-системи.',sharing:'private',version:0});
    }
  }
  return {rooms,entries:[...(stays.data||[]) as Entry[],...webBookings,...externalClosures],aiEnabled:Boolean(process.env.OPENAI_API_KEY)};
}

export const opsErrors: Record<string,string> = {
  OPS_INVALID:'Перевірте номер, дати й список гостей.',
  OPS_STALE:'Цей запис уже змінили. Оновіть шахматку й повторіть дію.',
  OPS_WEB_BOOKED:'Цей номер зайнятий онлайн-бронюванням.',
  OPS_WEB_CLOSED:'Номер закритий в онлайн-системі. Змініть це в панелі готелю.',
  OPS_NOT_CLOSED:'На ці дати немає внутрішнього закриття.',
  OPS_OVERLAP:'На ці дати в номері вже є бронювання або закриття.',
  OPS_SHARING:'На ці дати номер закритий або підселення несумісне.',
  OPS_CAPACITY:'У номері не вистачає місць на одну або кілька ночей.',
  OPS_DUPLICATE:'У цього гостя вже є бронювання в цьому готелі на одну або кілька ночей.',
};
