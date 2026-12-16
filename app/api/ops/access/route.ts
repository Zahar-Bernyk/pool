import { randomUUID } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { getOpsSession, issueOpsPin, matchOpsPin, opsActorId, opsAttemptKeys, opsDisplayName, opsHostAllowed, opsPinConfigured, pinCookie, pinCookieOptions, pinLifetime } from '@/lib/ops/pin';
import { opsInput, opsJson } from '@/lib/ops/server';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function POST(req:Request) {
  if(!opsHostAllowed(req.headers.get('host'))) return opsJson({error:'Сторінку не знайдено.'},404);
  const body=await opsInput(req,1024);
  if(!body) return opsJson({error:'Некоректний запит.'},400);
  if(body.action==='logout') {
    const session=getOpsSession();
    if(session) {
      const {error}=await createAdminClient().from('ops_access_log')
        .update({revoked_at:new Date().toISOString()}).eq('id',session).is('revoked_at',null);
      if(error) return opsJson({error:'Не вдалося завершити сеанс. Спробуйте ще раз.'},503);
    }
    const r=opsJson({ok:true});r.cookies.set(pinCookie,'',{...pinCookieOptions,maxAge:0});return r;
  }
  if(body.action!=='unlock') return opsJson({error:'Некоректний запит.'},400);
  if(!opsPinConfigured()) return opsJson({error:'Вхід за PIN ще не налаштовано.'},503);
  const name=opsDisplayName(body.firstName,body.lastName);
  if(!name) return opsJson({error:'Вкажіть своє ім’я та прізвище.'},400);
  const keys=opsAttemptKeys(req);
  const unavailable=()=>opsJson({error:'Тимчасово не вдалося перевірити PIN. Спробуйте пізніше.'},503);
  if(!keys) return unavailable();
  const session=randomUUID(),role=matchOpsPin(body.pin);
  const {data,error}=await createAdminClient().rpc('ops_role_pin_attempt',{
    p_client:keys.client,p_budget:keys.global,p_role:role,
    p_session:session,p_actor:opsActorId(name),p_name:name,
  });
  if(error) return unavailable();
  if(data==='limited') return opsJson({error:'Забагато невдалих спроб. Спробуйте пізніше.'},429);
  if(data==='denied') return opsJson({error:'Невірний PIN.'},403);
  if(data!=='allowed'||!role) return unavailable();
  const r=opsJson({ok:true,displayName:name,role});
  r.cookies.set(pinCookie,issueOpsPin(session),{...pinCookieOptions,maxAge:pinLifetime});
  return r;
}
