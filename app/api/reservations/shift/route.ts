import {getStaff} from '@/lib/events/auth';
import {journalActor, journalHostAllowed} from '@/lib/reservations/auth';
import {journalHost} from '@/lib/reservations/types';
import {opsInput, opsJson} from '@/lib/ops/server';
import {todayKyiv} from '@/lib/ops/types';
import {checkShift} from '@/lib/ops/shift-check';
import {shiftAdvice} from '@/lib/ops/shift-advice';
import {createAdminClient} from '@/lib/supabase/admin';
import {allow} from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const bad = () => opsJson({error:'Перевірте параметри запиту.'},400);
const denied = () => opsJson({error:'Увійдіть у робочий акаунт.'},401);
const unavailable = () => opsJson({error:'Не вдалося перевірити всі дані. Оновіть огляд.'},503);
const busy = () => opsJson({error:'Забагато запитів. Повторіть за хвилину.'},429);

export async function POST(req: Request) {
  if (!journalHostAllowed()) return opsJson({error:'Недоступно.'},404);
  if (req.headers.get('origin') !== 'https://' + journalHost) return opsJson({error:'Некоректне джерело.'},403);
  if (!/^Bearer [^\s,]+$/i.test(req.headers.get('authorization') || '')) return denied();
  try {
    const staff = await getStaff(req,true);
    if (!staff) return denied();
    const input = await opsInput(req,1024);
    if (!input) return bad();
    const {action,token,digest,alerts} = input;
    const change = action === 'preferences';
    const fields = change ? ['action','token','digest','alerts'] : ['action','token'];
    if ((!change && action !== 'check' && action !== 'advice') ||
        Object.keys(input).some(k=>!fields.includes(k)) ||
        (token !== undefined && (typeof token !== 'string' || !/^[a-f\d]{32,200}$/.test(token))) ||
        (change && (!token || typeof alerts !== 'boolean' || typeof digest !== 'boolean'))) return bad();

    const email = staff.email.toLowerCase();
    if (!allow('shift:' + journalActor(email),60)) return busy();
    const db = createAdminClient();
    if (action === 'advice') {
      const slot = await db.rpc('ops_take_ai_slot',{p_actor:journalActor(email)});
      if (slot.error) return unavailable();
      if (!slot.data) return busy();
    }

    const day = todayKyiv();
    const [shift,run] = await Promise.all([
      checkShift(day, staff.role === 'superadmin'),
      db.from('pm_shift_runs').select('finished_at').eq('kind','scan').eq('status','ok')
        .order('finished_at',{ascending:false}).limit(1).maybeSingle(),
    ]);
    if (run.error || day !== todayKyiv()) return unavailable();
    const checkedAt = Math.floor(Date.now()/1000);
    const lastRun = run.data?.finished_at ? Math.floor(Date.parse(run.data.finished_at)/1000) : null;
    let preferences: {alerts:boolean;digest:boolean} | undefined;
    if (token) {
      const devices = db.from('ops_push_devices');
      const request = change
        ? devices.update({shift_alerts:alerts,shift_digest:digest}).select('shift_alerts,shift_digest')
        : devices.select('shift_alerts,shift_digest');
      const row = await request.eq('token',token).eq('staff_email',email)
        .gte('updated_at',new Date(Date.now()-90*86400000).toISOString()).maybeSingle();
      if (row.error) return unavailable();
      if (!row.data && change) return opsJson({error:'Оновіть реєстрацію цього iPhone.'},403);
      if (row.data) preferences = {alerts:row.data.shift_alerts,digest:row.data.shift_digest};
    }
    // No background model spend. Failure to rank priorities must not hide a real warning.
    const advice = action === 'advice' ? await shiftAdvice(shift).catch(()=>undefined) : undefined;
    if (day !== todayKyiv()) return unavailable();
    return opsJson({...shift, checkedAt, lastRun, preferences, advice});
  } catch { return unavailable(); }
}
