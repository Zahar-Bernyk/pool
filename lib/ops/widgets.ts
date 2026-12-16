import { containsName, sameWord } from './matching';
import { addDays, hotelNames, isoDate, roomLabel, roomLayout, uuidPattern, type Calendar, type Entry, type Hotel, type Room } from './types';
import { assistantRange, availabilityReply, formatOpsDate, movementsReply, vacantRooms, type OpsDateRange } from './availability';

export const readModes = ['other','availability','bookings','arrivals','departures','movements'] as const;
type Mode = Exclude<typeof readModes[number], 'other'>;
export const isReadMode = (value: unknown): value is Mode => value !== 'other' && readModes.some(mode => mode === value);

// Explicit Realtime reads are a closed set. Never drop a malformed filter
// and inadvertently replace a narrow lookup with every guest in the hotel.
export function parseVoiceRead(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => !['mode','start','end','room','count','guest'].includes(key))) return null;
  const {mode, start, end, room, count, guest} = value as Record<string, unknown>;
  const range = assistantRange(start, end);
  if (!isReadMode(mode) || !range) return null;
  if (room !== undefined && (typeof room !== 'number' || !Number.isInteger(room) || room < 1 || room > 9999)) return null;
  if (count !== undefined && (mode !== 'availability' || typeof count !== 'number' ||
      !Number.isInteger(count) || count < 1 || count > 20)) return null;
  if (guest !== undefined && (mode === 'availability' || typeof guest !== 'string' ||
      guest.length > 100 || guest.trim().length < 2 ||
      !/^\p{L}[\p{L}\p{M}]*(?:[ '’ʼ-]\p{L}[\p{L}\p{M}]*)*$/u.test(guest.trim()))) return null;
  return {mode, range, room, count: count ?? 1, guest: guest?.trim()};
}

// Older app versions sometimes wrapped the utterance in tool instructions.
// Only recognise a complete, self-contained list request, never a substring.
export function bookingDay(prompt: string, today: string, hotel?: Hotel): string | undefined {
  const raw = prompt.normalize('NFKC').toLocaleLowerCase('uk').replace(/\s+/gu, ' ').trim();
  const wrapped = /^(?:користувач звернувся усно: «([^»]{2,200})»|повторний запит користувача: (?:потрібно )?([^.]{2,200}))\.? контекст: сьогодні в києві \d{4}-\d{2}-\d{2}/u.exec(raw);
  let text = (wrapped?.[1] || wrapped?.[2] || raw).replace(/[,.!?«»"]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (hotel !== 'opal') text = text.replace(/ (?:(?:у|в) )?(?:готел[іюь] )?підгорецьк(?:ий|ому|ого) маєт(?:ок|ку)(?= |$)/u, '');
  if (hotel !== 'manor') text = text.replace(/ (?:(?:у|в) (?:готел[іюь] )?|готел[іюь] )опал[уі]?(?= |$)/u, '');
  const match = /^(?:(?:покажи|показати|перевір|перевірити|виведи|дай|які|які є) )?(?:будь ласка )?(?:список )?(?:всі |усі |всіх |усіх |активні )?(?:бронювання|бронювань|броні|броней|броня|бронювання готелю|заброньовані номери|зайняті номери)(?: є)? (?:на )?(сьогодні|завтра|післязавтра|вчора|сьогоднішній день|\d{4}-\d{2}-\d{2})(?: будь ласка)?$/u.exec(text);
  if (!match) return;
  if (match[1].includes('-')) return isoDate(match[1]) ? match[1] : undefined;
  return addDays(today, match[1] === 'вчора' ? -1 : match[1] === 'завтра' ? 1 : match[1] === 'післязавтра' ? 2 : 0);
}

const tokens = (text: string): string[] => text.normalize('NFKC').toLocaleLowerCase('uk')
  .replace(/[’ʼ]/gu, "'").match(/[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*/gu) ?? [];

// The classifier may only point to words present in the request. Never broaden a failed guest
// search to every reservation, and never return a partial match on just one of two names.
function guestMatches(entries: Entry[], text: string, filter: unknown, includeWebNames: boolean): Entry[] {
  const request = tokens(text);
  // If the classifier missed an explicit guest, don't silently return a full guest list.
  const name = text.match(/(?:^|\s)(?:за прізвищем|прізвище|на ім'я|для гостя|для гості|бронювання(?: гостя| гості)?|бронь|заїзд гостя|виїзд гостя)\s+[\u00AB\u0022]?(\p{L}[\p{L}'-]*)/u)?.[1];
  const candidate = name && !/^(?:в|у|всі|усі|є|готел\p{L}*|з|із|від|на|до|по|за|протягом|для|та|номер\p{L}*|кімнат\p{L}*|будиноч\p{L}*|сьогодні|завтра|післязавтра|вчора|цього|цьому|цьогоріч|заїзд\p{L}*|виїзд\p{L}*|гостей|зараз|тепер|де|які|хто|коли|брон\p{L}*|підгорецьк\p{L}*|опал\p{L}*)$/u.test(name)
    ? name : '';
  const selected = typeof filter === 'string' ? tokens(filter) : tokens(candidate);
  if (filter != null && (!selected.length || !selected.every(word => request.some(token => sameWord(word,token)||sameWord(token,word))))) return [];
  if (!selected.length) {
    if (/(?:^|\s)(?:прізвище(?:м)?|ім'я|іменем|для гостя|для гості|на ім'я)\s+\p{L}/u.test(text)) return [];
    return entries;
  }
  // Online names are used for local matching only. item() still strips
  // every external guest, ID and version before a widget can leave the server.
  return entries.filter(e => (e.origin !== 'web' || includeWebNames) && e.guests.some(guest => {
    const words = tokens(guest);
    return containsName(words,selected);
  }));
}

type Item = {
  kind: 'free' | 'booking' | 'arrival' | 'departure';
  room: number; label: string; layout: string; capacity: number;
  checkIn: string; checkOut: string; guests: string[]; external: boolean;
  id?: string; version?: number; sharing?: Entry['sharing'];
};

function item(kind: Item['kind'], room: Room, range: OpsDateRange, stay?: Entry): Item {
  const external = stay?.origin === 'web';
  return {
    kind, room: room.number, label: roomLabel(room), layout: roomLayout(room), capacity: room.capacity,
    checkIn: stay?.check_in ?? range.start, checkOut: stay?.check_out ?? range.end,
    guests: !stay || external ? [] : stay.guests, external,
    ...(stay && !external && uuidPattern.test(stay.id) && stay.version > 0
      ? {id: stay.id, version: stay.version, sharing: stay.sharing} : {}),
  };
}

function bookingsReply(hotel: Hotel, range: OpsDateRange, items: Item[]) {
  const last = addDays(range.end, -1);
  const dates = range.start === last ? formatOpsDate(range.start) : formatOpsDate(range.start) + ' - ' + formatOpsDate(last);
  const header = hotelNames[hotel] + ' · ' + dates;
  if (!items.length) return header + '\nБронювань за запитом немає.';
  const rooms = [...new Set(items.map(i => i.label))].join(', ');
  return header + '\nКількість бронювань за період ' + items.length + '. ' + rooms + '.';
}

export function calendarAnswer(args: {
  hotel: Hotel; mode: Mode; calendar: Calendar; range: OpsDateRange; include?: ReadonlySet<number>;
  count: number; text: string; guestFilter?: unknown; withWidget: boolean; includeWebNames?: boolean;
}) {
  const {hotel,mode,calendar,range,include,count,text,guestFilter,withWidget} = args;
  const items: Item[] = [];
  let message: string;
  if (mode === 'availability') {
    if (count > 20) return {message:'Для такої групи вкажіть, на скільки окремих номерів її потрібно розподілити.'};
    message = availabilityReply(hotel, calendar, range, count, include);
    for (const room of vacantRooms(calendar, range, count, include)) items.push(item('free',room,range));
  } else {
    const rooms = new Map(calendar.rooms.map(r => [r.number, r]));
    const entries = guestMatches(calendar.entries.filter(e => e.kind === 'booking' && rooms.has(e.room)
      && (!include || include.has(e.room))), text, guestFilter, withWidget && args.includeWebNames === true);
    const inRange = (day: string) => day >= range.start && day < range.end;
    for (const entry of entries) {
      const room = rooms.get(entry.room)!;
      if (mode === 'bookings') {
        if (entry.check_in < range.end && entry.check_out > range.start) items.push(item('booking',room,range,entry));
      } else {
        if (mode !== 'departures' && inRange(entry.check_in)) items.push(item('arrival',room,range,entry));
        if (mode !== 'arrivals' && inRange(entry.check_out)) items.push(item('departure',room,range,entry));
      }
    }
    const date = (i: Item) => i.kind === 'departure' ? i.checkOut : i.checkIn;
    items.sort((a,b) => date(a).localeCompare(date(b)) || a.room - b.room || b.kind.localeCompare(a.kind));
    message = mode === 'bookings'
      ? bookingsReply(hotel, range, items)
      : movementsReply(hotel, {...calendar, entries}, range, mode);
  }
  // No names, notes, booking identifiers or versions in the spoken / legacy answer.
  return {message, ...(withWidget ? {widget: {
    kind: mode, hotel, start: range.start, end: range.end, total: items.length, items: items.slice(0,80),
  }} : {})};
}
