import { createAdminClient } from '@/lib/supabase/admin';
import { issueOpsPin, matchOpsPin, opsHostAllowed, opsPinConfigured, pinCookie, pinCookieOptions, pinLifetime } from '@/lib/ops/pin';
import { getOpsStaff, opsInput, opsJson } from '@/lib/ops/server';

export const dynamic='force-dynamic';
export const runtime='nodejs';

export async function POST(req:Request) {
  if(!opsHostAllowed(req.headers.get('host'))) return opsJson({error:'Сторінку не знайдено.'},404);
  const body=await opsInput(req,1024);
  if(!body) return opsJson({error:'Некоректний запит.'},400);
  if(body.action==='logout') {
    const r=opsJson({ok:true});r.cookies.set(pinCookie,'',{...pinCookieOptions,maxAge:0});return r;
  }
  if(body.action!=='unlock') return opsJson({error:'Некоректний запит.'},400);
  if(!opsPinConfigured()) return opsJson({error:'Вхід за PIN ще не налаштовано.'},503);
  const staff=await getOpsStaff();
  if(!staff) return opsJson({error:'Цей обліковий запис не має доступу до шахматки.'},401);
  const limit=await createAdminClient().rpc('ops_take_pin_attempt',{p_actor:staff.id});
  if(limit.error) return opsJson({error:'Тимчасово не вдалося перевірити PIN. Спробуйте пізніше.'},503);
  if(!limit.data) return opsJson({error:'Забагато спроб. Спробуйте через 15 хвилин.'},429);
  if(!matchOpsPin(body.pin)) return opsJson({error:'Невірний PIN.'},403);
  const r=opsJson({ok:true});
  r.cookies.set(pinCookie,issueOpsPin(staff.id),{...pinCookieOptions,maxAge:pinLifetime});
  return r;
}
