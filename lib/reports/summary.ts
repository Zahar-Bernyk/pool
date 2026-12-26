import 'server-only';
import {createClient as publicClient, type SupabaseClient} from '@supabase/supabase-js';
import {isAdminEmail} from '@/lib/supabase/admin-access';
import {createClient as cookieClient} from '@/lib/supabase/server';
import {todayKyiv} from '@/lib/ops/types';

// Carry the same authenticated identity through authentication and reads.
// An explicit mobile credential never falls back to a browser session.
export async function reportAccount(req:Request) {
  const auth=req.headers.get('authorization');
  const token=auth?.match(/^Bearer ([^\s,]+)$/i)?.[1];
  if(auth!==null&&!token) return null;
  const db:SupabaseClient=token?publicClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},
     global:{headers:{Authorization:'Bearer '+token}}}
  ):cookieClient();
  const {data,error}=await db.auth.getUser(token);
  const email=data?.user?.email;
  if(error||!email||!isAdminEmail(email))return null;
  return {db,email};
}

type Day={date:string;amount:number;count:number};

// Read only payment amounts and service dates. Use an exact count so a
// shorter PostgREST page or a partial failure cannot understate the report.
async function payments(db:SupabaseClient,table:'room_bookings'|'bookings') {
  const dateColumn=table==='bookings'?'date':'check_in';
  const days=new Map<string,Day>();
  let offset=0, expected:number|undefined;
  do {
    const {data,error,count}=await db.from(table)
      .select('service_day:'+dateColumn+',amount',{count:'exact'})
      .eq('status','active').eq('paid',true)
      .order('id',{ascending:true}).range(offset,offset+499)
      .abortSignal(AbortSignal.timeout(10000));
    if(error||!data||count===null||(expected!==undefined&&expected!==count)
        ||offset+data.length>count||(!data.length&&offset<count))throw new Error('Incomplete report');
    expected=count;
    for(const row of data as unknown as {service_day:string;amount:number}[]) {
      const date=row.service_day;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isSafeInteger(row.amount))throw new Error('Invalid report');
      const day=days.get(date)??{date,count:0,amount:0};
      day.count++;
      day.amount+=row.amount;
      if(!Number.isSafeInteger(day.amount))throw new Error('Invalid total');
      days.set(date,day);
    }
    offset+=data.length;
  } while(offset<expected);
  return [...days.values()].sort((a,b)=>a.date.localeCompare(b.date));
}

export async function paymentSummary(db:SupabaseClient) {
  const [hotel,pool]=await Promise.all([payments(db,'room_bookings'),payments(db,'bookings')]);
  return {today:todayKyiv(),hotel,pool};
}
