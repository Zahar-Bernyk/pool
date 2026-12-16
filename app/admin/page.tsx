import {redirect} from 'next/navigation';
import {getAdminEmail} from '@/lib/supabase/auth';
import {getStaff} from '@/lib/events/auth';
import {isHotel,isoDate} from '@/lib/ops/types';
import {WebDesk} from './desk/WebDesk';

export const dynamic='force-dynamic';
export const metadata={title:'PMaietok | Панель адміністратора',robots:{index:false,follow:false}};

export default async function AdminPage({searchParams}:{searchParams:{view?:string;hotel?:string;day?:string}}) {
  const email=await getAdminEmail();
  if(!email)redirect('/admin/login');
  const staff=await getStaff().catch(()=>null);
  const profile=staff?.email.toLowerCase()===email.toLowerCase()?staff:null;
  return <WebDesk site="admin" email={email} name={profile?.fullName||profile?.email||email} role={profile?.role||null}
    initialView={searchParams.view} initialHotel={isHotel(searchParams.hotel)?searchParams.hotel:undefined}
    initialDay={isoDate(searchParams.day)?searchParams.day:undefined} aiEnabled={Boolean(process.env.OPENAI_API_KEY)}/>;
}
