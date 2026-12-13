import 'server-only';
import { createHash } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { hotelNames, isoDate, roomLabel, type Change, type Hotel } from './types';
import { staffPushConfigured, pushToTokens, staffTokens, logDelivery, removeExpired, type PushDestination } from '@/lib/apns';

const labels:Record<Change['action'],string>={
  book:'Нове бронювання',edit:'Бронювання оновлено',cancel:'Бронювання скасовано',
  close:'Номер закрито',open:'Номер відкрито',
};
type Details = {hotel?:Hotel;day?:string};
type Message = Details & {body?:string};
type DB = ReturnType<typeof createAdminClient>;

// Calendar writes also have a durable per-change receipt. Other activities
// have no ops_changes FK, so collapse replays without fabricating audit rows.
const recent = new Map<string, number>();
async function deliver(
  title: string, destination: PushDestination, eventKey: string,
  describe: (db: DB) => Promise<Message>, changeId?: string,
) {
  if (!staffPushConfigured() || !eventKey) return;
  const collapseId = createHash('sha256').update(destination + ':' + eventKey).digest('hex');
  const now = Date.now();
  if ((recent.get(collapseId) || 0) > now) return;
  if (recent.size >= 1024) recent.delete(recent.keys().next().value!);
  recent.set(collapseId,now+60_000);
  let delivered = false;
  try {
    const db = createAdminClient();
    if (changeId) {
      const existing = await db.from('ops_push_events').select('change_id').eq('change_id',changeId).maybeSingle();
      if (existing.error) throw new Error('push history unavailable');
      if (existing.data) { delivered = true; return; }
    }
    const devices = await staffTokens(db,destination==='journal');
    if (!devices.length) return;
    const {hotel,day,body} = await describe(db);
    const date = isoDate(day) ? day : undefined;
    const summary = body || [hotel && hotelNames[hotel],date?.split('-').reverse().join('.')].filter(Boolean).join(' · ')
      || 'Деталі доступні після входу в PMaietok.';
    const report = await pushToTokens(devices,title,summary,{destination,collapseId,hotel,day:date});
    logDelivery(report);
    // A connection timeout or an Apple error must not permanently consume the
    // receipt before delivery. Retain the collapse ID for safe request replays.
    delivered = report.accepted > 0 && !report.failed && !report.configuration && !report.limited;
    if (delivered && changeId) {
      const {error} = await db.from('ops_push_events').upsert({change_id:changeId},{onConflict:'change_id',ignoreDuplicates:true});
      if (error) console.warn('PMaietok push receipt unavailable');
    }
    await removeExpired(db,report);
  } catch {
    // A push outage must never make a committed reservation look unsuccessful.
    console.warn('PMaietok staff notification failed');
  } finally {
    if (delivered) recent.set(collapseId,Date.now()+15*60_000);
    else recent.delete(collapseId);
  }
}

// Use only fixed titles from the server. Do not pass guest names, comments,
// amounts or customer-entered text to a device's lock screen.
export function notifyStaffActivity(title:string, destination:PushDestination, eventKey:string, details:Details={}) {
  return deliver(title,destination,eventKey,async()=>details);
}

export function notifyCalendarChange(changeId:string, hotel:Hotel, change:Change) {
  return deliver(labels[change.action],'ops_calendar',changeId,async db=>{
    const audit = change.action==='cancel'
      ? await db.from('ops_changes').select('prior').eq('id',changeId).eq('hotel',hotel).maybeSingle()
      : null;
    const room = change.room ?? audit?.data?.prior?.room;
    const day = change.check_in ?? audit?.data?.prior?.check_in;
    const unit = Number.isInteger(room)
      ? await db.from('ops_rooms').select('number,display_name').eq('hotel',hotel).eq('number',room).maybeSingle()
      : null;
    const body = [hotelNames[hotel],unit?.data && roomLabel(unit.data),isoDate(day) && day.split('-').reverse().join('.')]
      .filter(Boolean).join(' · ');
    return {hotel,day,body};
  },changeId);
}

export function notifyCalendarBatch(changeId:string, hotel:Hotel, changes:Change[]) {
  return deliver('Оновлено шахматку','ops_calendar',changeId,async()=>{
    const days = new Set(changes.map(c=>c.check_in));
    return {hotel,day:days.size===1?changes[0]?.check_in:undefined};
  },changeId);
}
