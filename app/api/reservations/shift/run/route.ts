import {createHash} from 'node:crypto';
import {journalHostAllowed} from '@/lib/reservations/auth';
import {createAdminClient} from '@/lib/supabase/admin';
import {todayKyiv} from '@/lib/ops/types';
import {checkShift, type ShiftData} from '@/lib/ops/shift-check';
import {allow, clientIp} from '@/lib/rate-limit';
import {pushToTokens, staffPushConfigured, staffTokens, type PushReport} from '@/lib/apns';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 50;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const response = (status: number) => new Response(null,{status, headers:{'Cache-Control':'no-store'}});
type DB = ReturnType<typeof createAdminClient>;
type Device = {token:string; staff_email:string; shift_alerts:boolean; shift_digest:boolean};
type Run = {id:string; kind:'scan'|'probe'; probe_hash:string|null};
type Results = {accepted:number; failures:number; issue_count:number|null; problem:string|null};
const key = (d: Device) => hash(d.token + ':' + d.staff_email);

function record(result: Results, report: PushReport) {
  if (report.accepted === 1) { result.accepted++; return true; }
  result.failures++;
  result.problem = report.configuration ? 'credentials' : report.invalid.length ? 'device' :
    report.limited ? 'limited' : 'unacknowledged';
  return false;
}

async function sendUpdate(db: DB, d: Device, shift: ShiftData, hour: number, result: Results) {
  if (!d.shift_alerts && !d.shift_digest) return;
  const device = key(d), day = shift.day;
  const prior = await db.from('pm_shift_receipts').select('digest,delivered')
    .eq('device',device).eq('day',day).maybeSingle();
  if (prior.error) throw Error('receipts');
  const digest = hour === 8 && d.shift_digest && !prior.data?.digest;
  const seen = new Set<string>(prior.data?.delivered ?? []);
  const fresh = d.shift_alerts ? shift.findings.filter(f=>!seen.has(f.id)) : [];
  if (!digest && !fresh.length) return;

  const arrivals = shift.hotels.reduce((n,h)=>n+h.arrivals,0);
  const departures = shift.hotels.reduce((n,h)=>n+h.departures,0);
  const title = digest ? 'Ранкове зведення' : 'Мініадміністратор';
  const body = digest
    ? 'Заїздів: ' + arrivals + '. Виїздів: ' + departures + '. Подій: ' + shift.events + '.' +
      (d.shift_alerts && shift.findings.length ? ' Потребують уваги: ' + shift.findings.length + '.' : '')
    : 'Нових зауважень: ' + fresh.length + '. Відкрийте огляд зміни для перевірки.';
  const collapseId = hash(JSON.stringify([day,digest,fresh.map(f=>f.id).sort()]));
  const report = await pushToTokens([d.token],title,body,{destination:'shift',day,collapseId});
  if (!record(result,report)) return;
  for (const f of fresh) seen.add(f.id);
  const saved = await db.from('pm_shift_receipts').upsert(
    {device,day,digest:digest || !!prior.data?.digest,delivered:[...seen]}, {onConflict:'device,day'});
  if (saved.error) throw Error('receipts');
}

async function perform(db: DB, run: Run, result: Results) {
  const day = todayKyiv();
  const scan = run.kind === 'scan' ? await checkShift(day,false) : null;
  const hour = Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
  if (scan) {
    if (todayKyiv() !== day || scan.day !== day) throw Error('clock');
    result.issue_count = scan.findings.length;
    if (hour < 8 || hour >= 21) return;
  }
  // Neither the mode nor the recipient can be selected by HTTP input.
  const active = await staffTokens(db);
  if (!scan && (run.kind !== 'probe' || !run.probe_hash || active.length !== 1)) throw Error('target');
  if (!active.length) return;
  if (!staffPushConfigured()) throw Error('credentials');
  for (let offset=0; offset<active.length; offset+=12) {
    const batch = active.slice(offset,offset+12);
    const devices = await db.from('ops_push_devices').select('token,staff_email,shift_alerts,shift_digest')
      .in('token',batch).gte('updated_at',new Date(Date.now()-90*86400000).toISOString());
    if (devices.error || !devices.data || devices.data.length !== batch.length) throw Error('target');
    if (!scan) {
      const phone = devices.data[0] as Device;
      if (phone.token !== active[0] || key(phone) !== run.probe_hash) throw Error('target');
      const report = await pushToTokens([phone.token],'PMaietok · Мініадміністратор',
        'Тестове сповіщення. Перевіряємо зв’язок із вашим iPhone.',{destination:'test',testId:run.id,collapseId:run.id});
      record(result,report);
      return;
    }
    const completed = await Promise.allSettled(devices.data.map(d=>sendUpdate(db,d,scan,hour,result)));
    if (completed.some(r=>r.status==='rejected')) throw Error('receipts');
  }
}

export async function POST(req: Request) {
  if (process.env.VERCEL_ENV !== 'production' ||
      (process.env.VERCEL_TARGET_ENV && process.env.VERCEL_TARGET_ENV !== 'production') ||
      !journalHostAllowed()) return response(404);
  const secret = /^Shift ((?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}){2})$/.exec(req.headers.get('authorization') || '');
  if (!secret) return response(401);
  if (!allow('shift-trigger:'+clientIp(req),15)) return response(429);
  try {
    const db = createAdminClient();
    // A single conditional UPDATE consumes the private job, even across server instances.
    const job = await db.from('pm_shift_runs').update({status:'running'}).eq('ticket',hash(secret[1]))
      .eq('status','queued').gt('created_at',new Date(Date.now()-180000).toISOString())
      .select('id,kind,probe_hash').maybeSingle();
    if (job.error) return response(503);
    if (!job.data) return response(401);
    const result: Results = {accepted:0,failures:0,issue_count:null,problem:null};
    try { await perform(db,job.data,result); }
    catch (err) {
      result.failures++;
      result.problem = err instanceof Error && ['clock','receipts','target','credentials'].includes(err.message)
        ? err.message : 'scan';
    }
    const saved = await db.from('pm_shift_runs').update({...result,
      finished_at:new Date().toISOString(),status:result.failures ? 'failed' : 'ok'})
      .eq('id',job.data.id).eq('status','running');
    return response(saved.error || result.failures ? 503 : 204);
  } catch { return response(503); }
}
