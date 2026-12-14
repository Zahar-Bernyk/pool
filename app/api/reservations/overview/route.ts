import {journalActor,journalStaff} from '@/lib/reservations/auth';
import {checkShift} from '@/lib/ops/shift-check';
import {shiftAdvice} from '@/lib/ops/shift-advice';
import {opsInput,opsJson} from '@/lib/ops/server';
import {todayKyiv} from '@/lib/ops/types';
import {allow} from '@/lib/rate-limit';
import {createAdminClient} from '@/lib/supabase/admin';

export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=30;

const failed=()=>opsJson({error:'Не вдалося перевірити зміну. Оновіть огляд.'},503);
const busy=()=>opsJson({error:'Забагато запитів. Повторіть за хвилину.'},429);
async function overview(req:Request, advise:boolean) {
  try {
    const staff=await journalStaff(req);
    if(!staff)return opsJson({error:'Увійдіть знову, щоб переглянути зміну.'},401);
    const actor=journalActor(staff.email.toLowerCase());
    if(!allow('overview:'+actor,45))return busy();
    if(advise) {
      if(staff.role!=='superadmin')return opsJson({error:'Недостатньо прав.'},403);
      const body=await opsInput(req,512);
      if(body?.action!=='advice'||Object.keys(body).length!==1)return opsJson({error:'Перевірте запит.'},400);
      const slot=await createAdminClient().rpc('ops_take_ai_slot',{p_actor:actor});
      if(slot.error)return failed();
      if(!slot.data)return busy();
    }
    // Same aggregate, privacy rules and Kyiv day boundary as the iPhone.
    const day=todayKyiv();
    const shift=await checkShift(day,staff.role==='superadmin',true);
    const advice=advise?await shiftAdvice(shift).catch(()=>undefined):undefined;
    if(day!==todayKyiv())return failed();
    return opsJson({...shift,advice,checkedAt:Math.floor(Date.now()/1000)});
  } catch {return failed();}
}
export const GET=(req:Request)=>overview(req,false);
export const POST=(req:Request)=>overview(req,true);
