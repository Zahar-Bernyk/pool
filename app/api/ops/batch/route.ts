import { createAdminClient } from '@/lib/supabase/admin';
import { getCalendarUser, opsErrors, opsInput, opsJson } from '@/lib/ops/server';
import { isHotel, normalizeChange, uuidPattern, type Change } from '@/lib/ops/types';
import { notifyCalendarBatch } from '@/lib/ops/notifications';

export const dynamic='force-dynamic';

export async function POST(req:Request) {
  const user=await getCalendarUser(req);
  if(user===undefined)return opsJson({error:'Тимчасово не вдалося перевірити сеанс. Спробуйте ще раз.'},503);
  if(!user)return opsJson({error:'Увійдіть у шахматку.'},401);
  if(user.role!=='editor')return opsJson({error:'Цей сеанс дозволяє лише перегляд шахматки.'},403);
  const body=await opsInput(req,96000);
  if(!body||!isHotel(body.hotel)||typeof body.requestId!=='string'||!uuidPattern.test(body.requestId)
      ||typeof body.preview!=='boolean'||!Array.isArray(body.changes)||body.changes.length<1||body.changes.length>30)
    return opsJson({error:'Виберіть готель і від 1 до 30 змін.'},400);
  const changes:Change[]=[];
  for(const [i,raw] of body.changes.entries()){
    const change=normalizeChange(raw);
    if(!change||!['book','edit','cancel'].includes(change.action)||change.reopen)
      return opsJson({error:opsErrors.OPS_INVALID,row:i+1},400);
    changes.push(change);
  }
  const {data,error}=await createAdminClient().rpc('ops_apply_batch',{
    p_actor:user.id,p_hotel:body.hotel,p_id:body.requestId,p_changes:changes,p_preview:body.preview
  });
  if(error||!data)return opsJson({error:opsErrors[error?.message||'']||'Не вдалося перевірити пакет бронювань.'},503);
  if(!data.ok)return opsJson({error:opsErrors[data.code]||opsErrors.OPS_INVALID,row:data.row},409);
  if(!body.preview) await notifyCalendarBatch(body.requestId,body.hotel,changes);
  return opsJson({changed:data.changed});
}
