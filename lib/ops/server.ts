import 'server-only';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isOpsRole, moveMonth, type Calendar, type Entry, type Hotel, type OpsRole } from './types';
import { getOpsSession, opsHostAllowed } from './pin';
import { journalActor,journalStaff } from '@/lib/reservations/auth';

// null requires a new sign-in, undefined means the session check was unavailable.
export async function getOpsUser():Promise<{id:string;displayName:string;role:OpsRole}|null|undefined> {
  if(!opsHostAllowed()) return null;
  const session=getOpsSession();
  if(!session) return null;
  try {
    const {data,error}=await createAdminClient().from('ops_access_log').select('actor,display_name,access_role')
      .eq('id',session).is('revoked_at',null).abortSignal(AbortSignal.timeout(6000)).maybeSingle();
    if(error) return undefined;
    return data&&isOpsRole(data.access_role)?{id:data.actor,displayName:data.display_name,role:data.access_role}:null;
  } catch {return undefined;}
}
export async function getCalendarUser(req:Request) {
  let user;
  if(new URL(req.url).pathname.startsWith('/api/reservations/calendar')) {
    const staff=await journalStaff(req);
    user=staff?{id:journalActor(staff.email),displayName:staff.fullName||staff.email,role:staff.role==='superadmin'?'editor' as const:'viewer' as const,restricted:staff.role!=='superadmin'}:null;
  } else user=await getOpsUser();
  // Reject stale tabs after a sign-in elsewhere. Headers never grant access.
  const name=req.headers.get('x-ops-editor'),role=req.headers.get('x-ops-role');
  if(user && ((name!==null && name!==encodeURIComponent(user.displayName)) || (role!==null && role!==user.role)))return null;
  return user;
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
  return loadCalendarRange(hotel,`${month}-01`,`${moveMonth(month,1)}-01`);
}

// includeWebNames is solely for matching a staff member's explicit guest query
// on the server. Never use the enriched calendar for a model or client response.
export async function loadCalendarRange(hotel:Hotel,start:string,end:string,includeDepartures=false,includeWebNames=false): Promise<Calendar> {
  const db=createAdminClient();
  const endFilter=includeDepartures?'gte':'gt';
  const website = hotel!=='manor'?null:includeWebNames
    ?db.from('room_bookings').select('id,room,check_in,check_out,name')
    :db.from('room_bookings').select('id,room,check_in,check_out');
  const [catalog,stays,web]=await Promise.all([
    db.from('ops_rooms').select('hotel,number,description,capacity,display_name').eq('hotel',hotel).order('number'),
    db.from('ops_entries').select('id,room,check_in,check_out,kind,guests,note,sharing,version').eq('hotel',hotel).eq('status','active').lt('check_in',end).filter('check_out',endFilter,start).order('check_in'),
    website?.eq('status','active').lt('check_in',end).filter('check_out',endFilter,start)
  ]);
  if(catalog.error||stays.error||web?.error) throw new Error('OPS_READ');
  if((stays.data?.length||0)>=1000||(web?.data?.length||0)>=1000) throw new Error('OPS_RANGE_LIMIT');
  const rooms=catalog.data||[];
  const webBookings:Entry[]=(web?.data||[]).map(r=>({
    id:r.id,room:r.room,check_in:r.check_in,check_out:r.check_out,kind:'booking',origin:'web',
    guests:includeWebNames?('name' in r && typeof r.name==='string'?[r.name]:[]):['Веб-бронювання'],
    note:'Змінюється у панелі онлайн-бронювань.',sharing:'private',version:0
  }));
  return {rooms,entries:[...(stays.data||[]) as Entry[],...webBookings],aiEnabled:Boolean(process.env.OPENAI_API_KEY)};
}

export const opsErrors: Record<string,string> = {
  OPS_INVALID:'Перевірте номер, дати й список гостей.',
  OPS_STALE:'Цей запис уже змінили. Оновіть шахматку й повторіть дію.',
  OPS_WEB_BOOKED:'Цей номер зайнятий онлайн-бронюванням.',
  OPS_WEB_CLOSED:'Закриття онлайн-продажу ще не відокремлені від внутрішньої шахматки.',
  OPS_NOT_CLOSED:'На ці дати немає внутрішнього закриття.',
  OPS_OVERLAP:'На ці дати в номері вже є бронювання або закриття.',
  OPS_SHARING:'На ці дати номер закритий або підселення несумісне.',
  OPS_CAPACITY:'У номері не вистачає місць на одну або кілька ночей.',
  OPS_DUPLICATE:'У цього гостя вже є бронювання в цьому готелі на одну або кілька ночей.',
};
