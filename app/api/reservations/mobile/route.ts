import { NextResponse } from 'next/server';
import { getStaff } from '@/lib/events/auth';
import { journalHost } from '@/lib/reservations/types';
import { journalHostAllowed,mobileCookie } from '@/lib/reservations/auth';
import { opsJson } from '@/lib/ops/server';
import { isoDate,isHotel } from '@/lib/ops/types';

export const dynamic='force-dynamic';
export async function GET(req:Request) {
  if(!journalHostAllowed())return opsJson({error:'Недоступно.'},404);
  const token=req.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{32,4096})$/i)?.[1];
  if(!token||!(await getStaff(req,true)))return opsJson({error:'Цей обліковий запис не має доступу.'},401);
  const search=new URL(req.url).searchParams;
  const location=new URL('/reservations','https://'+journalHost);
  // The native app supplies the top bar and its own navigation in both orientations.
  location.searchParams.set('app','1');
  if(search.get('view')==='calendar') {
    location.searchParams.set('view','calendar');
    const hotel=search.get('hotel'),day=search.get('day');
    if(isHotel(hotel))location.searchParams.set('hotel',hotel);
    if(isoDate(day))location.searchParams.set('day',day);
  }
  const res=NextResponse.redirect(location,303);
  res.headers.set('Cache-Control','private, no-store');
  res.headers.set('X-Robots-Tag','noindex, nofollow');
  res.cookies.set(mobileCookie,token,{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:3600});
  return res;
}
