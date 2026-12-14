import 'server-only';
import { createHash } from 'node:crypto';
import { VENUES } from '@/lib/events/filter';
import { ROOM_HOLD_MINUTES } from '@/lib/room-booking-service';
import { createAdminClient } from '@/lib/supabase/admin';
import { addDays, hotelNames, isHotel, isoDate, type Hotel, type Sharing } from './types';

export type ShiftFinding = {
  id: string;
  priority: 'urgent' | 'review';
  title: string;
  detail: string;
  day: string;
  hotel?: Hotel;
  room?: number;
  destination: 'ops_calendar' | 'events' | 'journal' | 'pool';
};
export type RoomState={number:number;state:'free'|'closed'|'booking'|'hold'};
export type ShiftData = {
  day: string;
  through: string;
  hotels: Array<{hotel: Hotel; free: number; total: number; arrivals: number; departures: number; rooms?:RoomState[]}>;
  events: number;
  orders?: number;
  findings: ShiftFinding[];
};

type Stay = {
  key: string; start: string; end: string; count: number; sharing: Sharing;
  kind: 'booking' | 'closed' | 'hold'; web: boolean; extraBed: boolean;
};
type Unit = {hotel: Hotel; number: number; capacity: number; stays: Stay[]};
type Occasion = {id: string; event_date: string; end_date: string | null; status: string; venue: string | null};

function complete<T>(result: {data: T[] | null; error: unknown; count: number | null}): T[] {
  // If PostgREST capped a result, never present a partial calendar as all clear.
  if (result.error || !result.data || result.count !== result.data.length) throw Error('Incomplete shift data');
  return result.data;
}

function fingerprint(scope: string, keys: string[]) {
  return createHash('sha256').update(JSON.stringify([scope, keys.sort()])).digest('hex');
}

function roomIssue(unit: Unit, night: string, occupied: Stay[]): ShiftFinding | undefined {
  const stays = occupied.filter(s => s.kind === 'booking');
  if (!stays.length) return;
  const issues: string[] = [];
  if (occupied.some(s => s.kind === 'closed')) issues.push('Бронювання збігається із закриттям номера.');
  if (stays.length > 1) {
    if (stays.some(s => s.web)) issues.push('Бронювання з сайту накладається на інше бронювання.');
    else if (stays.some(s => s.sharing === 'private')) issues.push('Є підселення до окремого бронювання.');
    else if (stays.some(s => s.sharing !== stays[0].sharing)) issues.push('Не збігаються умови підселення.');
  }
  const count = stays.reduce((n, s) => n + s.count, 0);
  const capacity = unit.capacity + (stays.some(s => s.extraBed) ? 1 : 0);
  if (count > capacity) issues.push(`Кількість гостей перевищує місткість (${count} з ${capacity}).`);
  if (!issues.length) return;
  const {hotel, number} = unit;
  const name = hotel === 'manor' && number >= 901 && number <= 903 ? 'Будиночок ' + (number - 900) : '№' + number;
  return {
    id: fingerprint(`${hotel}:${number}`, occupied.map(s => s.key)), day: night, hotel,
    destination: 'ops_calendar', priority: 'urgent', title: `${hotelNames[hotel]} · ${name}`,
    detail: issues.join(' ') + ' Перевірте розміщення в шахматці.',
  };
}

function eventIssues(active: Occasion[], day: string): ShiftFinding[] {
  const findings: ShiftFinding[] = [];
  const groups = new Map<string, Occasion[]>();
  // Never interpolate free-form venue, contact or note fields in an alert.
  for (const event of active) {
    const venue = (event.venue || '').trim().toLocaleLowerCase('uk').replace(/\s+/g, ' ');
    if (!venue || venue === 'банкетна зала') {
      if (event.status === 'confirmed') findings.push({
        id: fingerprint('missing-venue', [event.id, event.event_date]), day, priority: 'review', destination: 'events',
        title: 'Уточніть місце події', detail: 'Для підтвердженої події виберіть конкретну залу або палац.',
      });
      continue;
    }
    const group = groups.get(venue) || [];
    group.push(event);
    groups.set(venue, group);
  }
  for (const [venue, group] of groups) {
    if (group.length < 2) continue;
    const label = VENUES.find(v => v.toLocaleLowerCase('uk') === venue);
    // The journal permits same-day events with distinct time slots.
    findings.push({
      id: fingerprint('events:' + venue, group.map(e => e.id + ':' + e.event_date)), day,
      destination: 'events', priority: 'review', title: label ? label + ' · Збіг дат' : 'Події в одному місці',
      detail: `На цю дату є кілька подій (${group.length}). Звірте час проведення` +
        (group.some(e => e.status === 'tentative') ? ' та статус попередніх заявок.' : '.'),
    });
  }
  return findings;
}

// The caller resolves the Kyiv business date and checks the staff role.
// No expiry jobs, mutations, customer messages or model calls during a scan.
export async function checkShift(day: string, superadmin: boolean, roomMap=false): Promise<ShiftData> {
  if (!isoDate(day)) throw Error('Invalid shift date');
  const through = addDays(day, 7);
  const db = createAdminClient();
  const cutoff = new Date(Date.now() - ROOM_HOLD_MINUTES * 60_000).toISOString();
  const [rooms, internal, website, events, orders] = await Promise.all([
    db.from('ops_rooms').select('hotel,number,capacity', {count:'exact'}),
    db.from('ops_entries').select('id,hotel,room,check_in,check_out,kind,sharing,guests', {count:'exact'})
      .eq('status','active').lte('check_in',through).gte('check_out',day),
    db.from('room_bookings').select('id,room,check_in,check_out,paid,manual,guests,extra_bed', {count:'exact'})
      .eq('status','active').lte('check_in',through).gte('check_out',day)
      .or(`paid.eq.true,manual.eq.true,created_at.gte.${cutoff}`),
    db.from('event_bookings').select('id,event_date,end_date,status,venue', {count:'exact'})
      .in('status',['tentative','confirmed']).lte('event_date',through)
      .or(`event_date.gte.${day},end_date.gte.${day}`),
    superadmin ? db.from('reservation_orders').select('id', {count:'exact',head:true})
      .eq('status','confirmed').eq('service_date',day) : null,
  ]);
  const units = new Map<string, Unit>();
  for (const {hotel,number,capacity} of complete(rooms)) {
    const key = hotel + ':' + number;
    if (!isHotel(hotel) || !Number.isInteger(number) || number < 1 || !Number.isInteger(capacity)
        || capacity < 1 || units.has(key)) throw Error('Invalid room catalog');
    units.set(key, {hotel,number,capacity,stays:[]});
  }

  // Only the guest count leaves this conversion. No names go into IDs, logs or reports.
  function add(hotel: Hotel, row: {id:string; room:number; check_in:string; check_out:string},
               stay: Omit<Stay,'key'|'start'|'end'>) {
    const unit = units.get(hotel + ':' + row.room);
    if (!unit || !row.id || !isoDate(row.check_in) || !isoDate(row.check_out) || row.check_in >= row.check_out
        || !['booking','closed','hold'].includes(stay.kind) || !['men','women','private'].includes(stay.sharing)
        || !Number.isInteger(stay.count) || (stay.kind === 'closed' ? stay.count !== 0 : stay.count < 1)) {
      throw Error('Invalid stay');
    }
    const key = [stay.web ? 'web' : 'internal',row.id,row.check_in,row.check_out,stay.kind,stay.sharing,stay.count].join(':');
    unit.stays.push({...stay,key,start:row.check_in,end:row.check_out});
  }
  for (const row of complete(internal)) {
    if (!Array.isArray(row.guests)) throw Error('Invalid occupancy');
    add(row.hotel, row, {kind:row.kind, sharing:row.sharing, count:row.guests.length, web:false, extraBed:false});
  }
  for (const row of complete(website)) {
    add('manor', row, {kind:row.paid || row.manual ? 'booking' : 'hold',
      sharing:'private', count:row.guests, web:true, extraBed:row.extra_bed === true});
  }

  const hotels = (['manor','opal'] as const).map(hotel => {
    const rooms = [...units.values()].filter(unit => unit.hotel === hotel);
    if (!rooms.length) throw Error('Missing hotel');
    let free = 0, arrivals = 0, departures = 0;
    for (const {stays} of rooms) {
      if (!stays.some(s => s.start <= day && s.end > day)) free++;
      arrivals += stays.filter(s => s.kind === 'booking' && s.start === day).length;
      departures += stays.filter(s => s.kind === 'booking' && s.end === day).length;
    }
    const summary={hotel,free,total:rooms.length,arrivals,departures};
    if(!roomMap)return summary;
    const map=rooms.sort((a,b)=>a.number-b.number).map(({number,stays}):RoomState=>{
      const nights=stays.filter(s=>s.start<=day&&s.end>day);
      return {number,state:nights.some(s=>s.kind==='closed')?'closed':
        nights.some(s=>s.kind==='booking')?'booking':nights.length?'hold':'free'};
    });
    return {...summary,rooms:map};
  });

  const occasions: Occasion[] = complete(events);
  if (occasions.some(e => !e.id || !isoDate(e.event_date) ||
      (e.end_date != null && (!isoDate(e.end_date) || e.end_date < e.event_date)))) throw Error('Invalid event dates');
  const findings = new Map<string, ShiftFinding>();
  const remember = (f?: ShiftFinding) => { if (f && !findings.has(f.id)) findings.set(f.id, f); };
  let todayEvents = 0;
  for (let date = day; date <= through; date = addDays(date, 1)) {
    // Checkout is exclusive for hotel nights. Both dates count for events.
    for (const unit of units.values()) {
      const occupied = unit.stays.filter(s => s.kind !== 'hold' && s.start <= date && date < s.end);
      const issue=roomIssue(unit,date,occupied);
      if(issue&&roomMap)issue.room=unit.number;
      remember(issue);
    }
    const active = occasions.filter(e => e.event_date <= date && date <= (e.end_date || e.event_date));
    if (date === day) todayEvents = active.filter(e => e.status === 'confirmed').length;
    eventIssues(active, date).forEach(remember);
  }
  const report: ShiftData = {day, through, hotels, events:todayEvents,
    findings:[...findings.values()].sort((a,b) => {
      if (a.priority !== b.priority) return a.priority === 'urgent' ? -1 : 1;
      return a.day.localeCompare(b.day) || a.id.localeCompare(b.id);
    })};
  if (superadmin) {
    if (!orders || orders.error || orders.count == null) throw Error('Incomplete order count');
    report.orders = orders.count;
  }
  return report;
}
