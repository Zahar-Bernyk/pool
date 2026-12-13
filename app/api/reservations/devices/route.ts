import { getStaff } from '@/lib/events/auth';
import { journalHostAllowed } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { opsInput,opsJson } from '@/lib/ops/server';

export const dynamic='force-dynamic';

async function changeDevice(req:Request,remove:boolean) {
  if(!journalHostAllowed())return opsJson({error:'Недоступно.'},404);
  const staff=await getStaff(req,true);
  if(!staff)return opsJson({error:'Увійдіть у робочий акаунт PMaietok.'},401);
  const input=await opsInput(req,2048);
  const token=typeof input?.token==='string'?input.token.trim().toLowerCase():'';
  if(!/^[0-9a-f]{32,200}$/.test(token))return opsJson({error:'Некоректна реєстрація пристрою.'},400);
  const db=createAdminClient();
  const result=remove
    ? await db.from('ops_push_devices').delete().eq('token',token).eq('staff_email',staff.email.toLowerCase())
    : await db.from('ops_push_devices').upsert({token,staff_email:staff.email.toLowerCase(),updated_at:new Date().toISOString()},{onConflict:'token'});
  return result.error?opsJson({error:'Не вдалося оновити сповіщення.'},503):opsJson({ok:true});
}

export const POST=(req:Request)=>changeDevice(req,false);
export const DELETE=(req:Request)=>changeDevice(req,true);
