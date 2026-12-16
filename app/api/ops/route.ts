import { getCalendarUser, loadCalendar, opsErrors, opsInput, opsJson } from '@/lib/ops/server';
import { isHotel, monthValid, normalizeChange, uuidPattern } from '@/lib/ops/types';
import { notifyCalendarChange } from '@/lib/ops/notifications';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic='force-dynamic';

function sessionUnavailable() {
  return opsJson({error:'Тимчасово не вдалося перевірити сеанс. Спробуйте ще раз.'},503);
}
export async function GET(req:Request) {
  const user=await getCalendarUser(req);
  if(user===undefined) return sessionUnavailable();
  if(!user) return opsJson({error:'Увійдіть у шахматку.'},401);
  const params=new URL(req.url).searchParams;
  const hotel=params.get('hotel'),month=params.get('month');
  if(!isHotel(hotel)||!monthValid(month)) return opsJson({error:'Некоректний готель або місяць.'},400);
  try {
    const calendar=await loadCalendar(hotel,month);
    const entries='restricted' in user&&user.restricted?calendar.entries.map(({guests,note,...row})=>({...row,guests:row.kind==='booking'?guests.map(()=> 'Гість'):[],note:''})):calendar.entries;
    return opsJson({...calendar,entries,aiEnabled:user.role==='editor'&&calendar.aiEnabled,session:{displayName:user.displayName,role:user.role}});
  }
  catch {return opsJson({error:'Не вдалося завантажити календар із бази.'},503);}
}

export async function POST(req:Request) {
  const user=await getCalendarUser(req);
  if(user===undefined) return sessionUnavailable();
  if(!user) return opsJson({error:'Увійдіть у шахматку.'},401);
  if(user.role!=='editor') return opsJson({error:'Цей сеанс дозволяє лише перегляд шахматки.'},403);
  const body=await opsInput(req);
  if(!body||!isHotel(body.hotel)||typeof body.requestId!=='string'||!uuidPattern.test(body.requestId)) return opsJson({error:'Некоректний запит.'},400);
  const change=normalizeChange(body.change);
  if(!change) return opsJson({error:opsErrors.OPS_INVALID},400);
  const {data,error}=await createAdminClient().rpc('ops_apply_change',{p_actor:user.id,p_hotel:body.hotel,p_id:body.requestId,p_change:change})
    .abortSignal(AbortSignal.timeout(10000));
  if(error) {
    const friendly=opsErrors[error.message];
    if(error.message==='OPS_STALE') return opsJson({error:friendly,code:'OPS_STALE'},409);
    if(friendly) return opsJson({error:friendly},409);
    return opsJson({error:'Не вдалося підтвердити збереження. Перевірте календар перед повторною спробою.',code:'UNKNOWN_SAVE'},503);
  }
  await notifyCalendarChange(body.requestId,body.hotel,change);
  return opsJson({result:data});
}
