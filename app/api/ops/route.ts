import { getOpsUser, loadCalendar, opsErrors, opsInput, opsJson } from '@/lib/ops/server';
import { isHotel, monthValid, normalizeChange, uuidPattern } from '@/lib/ops/types';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic='force-dynamic';

export async function GET(req:Request) {
  if(!await getOpsUser()) return opsJson({error:'Увійдіть з обліковим записом оператора.'},401);
  const params=new URL(req.url).searchParams;
  const hotel=params.get('hotel'),month=params.get('month');
  if(!isHotel(hotel)||!monthValid(month)) return opsJson({error:'Некоректний готель або місяць.'},400);
  try {return opsJson(await loadCalendar(hotel,month));}
  catch {return opsJson({error:'Не вдалося завантажити календар із бази.'},503);}
}

export async function POST(req:Request) {
  const user=await getOpsUser();
  if(!user) return opsJson({error:'Увійдіть з обліковим записом оператора.'},401);
  const body=await opsInput(req);
  if(!body||!isHotel(body.hotel)||typeof body.requestId!=='string'||!uuidPattern.test(body.requestId)) return opsJson({error:'Некоректний запит.'},400);
  const change=normalizeChange(body.change);
  if(!change) return opsJson({error:opsErrors.OPS_INVALID},400);
  const {data,error}=await createAdminClient().rpc('ops_apply_change',{p_actor:user.id,p_hotel:body.hotel,p_id:body.requestId,p_change:change});
  if(error) {
    const friendly=opsErrors[error.message];
    return opsJson({error:friendly||'Не вдалося зберегти зміни. Спробуйте ще раз.'},friendly?409:503);
  }
  return opsJson({result:data});
}
