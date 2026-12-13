import { getStaff } from '@/lib/events/auth';
import { journalActor, journalHostAllowed } from '@/lib/reservations/auth';
import { journalHost } from '@/lib/reservations/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { opsInput, opsJson } from '@/lib/ops/server';
import { allow } from '@/lib/rate-limit';
import { pushToTokens, removeExpired, staffPushConfigured } from '@/lib/apns';

export const dynamic='force-dynamic';
export const runtime='nodejs';

const failure = () => opsJson({error:'Не вдалося оновити сповіщення. Спробуйте ще раз.'},503);
const busy = () => opsJson({error:'Забагато перевірок. Спробуйте за хвилину.'},429);

async function testDevice(token: string, email: string, testId?: string) {
  const db = createAdminClient();
  const device = await db.from('ops_push_devices').select('token')
    .eq('token',token).eq('staff_email',email)
    .gte('updated_at',new Date(Date.now()-90*86400000).toISOString()).maybeSingle();
  if (device.error) return failure();
  if (!device.data) return opsJson({error:'Спочатку підключіть сповіщення на цьому пристрої.'},403);
  if (!staffPushConfigured()) return opsJson({error:'Сповіщення на сервері ще не налаштовані.'},503);

  // Separate quota from voice and chat, including a shared cross-instance limit.
  const actor = journalActor('push-test:' + email);
  if (!allow(actor,3,60_000)) return busy();
  const quota = await db.rpc('ops_take_ai_slot',{p_actor:actor});
  if (quota.error || typeof quota.data !== 'boolean') return failure();
  if (!quota.data) return busy();

  const report = await pushToTokens([token], 'PMaietok', 'Тестове сповіщення. Цей пристрій підключено.', {destination:'test',testId});
  if (report.accepted === 1) return opsJson({ok:true});
  if (report.invalid.length) {
    await removeExpired(db,report);
    return opsJson({error:'Apple не розпізнала пристрій. Повторно підключіть сповіщення у версії з TestFlight.'},409);
  }
  if (report.limited) return busy();
  if (report.configuration) return opsJson({error:'Apple відхилила налаштування сервера сповіщень.'},503);
  return opsJson({error:'Немає підтвердження від Apple. Спробуйте пізніше.'},502);
}

async function changeDevice(req: Request, remove: boolean) {
  if (!journalHostAllowed()) return opsJson({error:'Недоступно.'},404);
  if (req.headers.get('origin') !== 'https://'+journalHost) return opsJson({error:'Некоректне джерело запиту.'},403);
  try {
    const staff = await getStaff(req,true);
    if (!staff) return opsJson({error:'Увійдіть у робочий акаунт PMaietok.'},401);
    const input = await opsInput(req,2048);
    const token = typeof input?.token === 'string' ? input.token.trim().toLowerCase() : '';
    if (!input || !/^[0-9a-f]{32,200}$/.test(token) ||
        (Object.hasOwn(input,'test') && (remove || typeof input.test !== 'boolean')) ||
        (input.testId !== undefined && (input.test !== true || typeof input.testId !== 'string' ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.testId))) ||
        Object.keys(input).some(key => !['token','test','testId'].includes(key))) {
      return opsJson({error:'Некоректна реєстрація пристрою.'},400);
    }
    const email = staff.email.toLowerCase();
    if (input.test === true) return await testDevice(token,email,input.testId as string | undefined);

    const db = createAdminClient();
    const result = remove
      ? await db.from('ops_push_devices').delete().eq('token',token).eq('staff_email',email)
      : await db.from('ops_push_devices').upsert({token,staff_email:email,updated_at:new Date().toISOString()},{onConflict:'token'});
    if (result.error) return failure();
    return opsJson(remove ? {ok:true} : {ok:true,configured:staffPushConfigured()});
  } catch { return failure(); }
}

export const POST = (req:Request) => changeDevice(req,false);
export const DELETE = (req:Request) => changeDevice(req,true);
