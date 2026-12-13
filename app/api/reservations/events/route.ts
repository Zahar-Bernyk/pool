import { notifyStaffActivity } from '@/lib/ops/notifications';
import { createHash } from 'node:crypto';
import { generateEventCode } from '@/lib/events/code';
import { EVENT_TYPES, VENUES } from '@/lib/events/filter';
import { opsInput, opsJson } from '@/lib/ops/server';
import { isoDate, uuidPattern } from '@/lib/ops/types';
import { journalStaff } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const bad = (error: string) => opsJson({ error }, 400);
const failed = () => opsJson({ error: 'Не вдалося зберегти подію. Спробуйте ще раз.' }, 503);
const optional = (value: unknown) => typeof value === 'string' ? value.trim() || null : null;
const day = (iso: string) => iso.split('-').reverse().join('.');

export async function POST(req: Request) {
  const staff = await journalStaff(req);
  if (!staff) return opsJson({ error: 'Увійдіть у журнал.' }, 401);
  if (staff.role !== 'superadmin') return opsJson({ error: 'Недостатньо прав.' }, 403);
  const b = await opsInput(req, 12288);
  if (!b || typeof b.requestId !== 'string' || !uuidPattern.test(b.requestId)) return bad('Перевірте запит.');
  const { event_type, venue, event_date, end_date, status } = b;
  if (typeof event_type !== 'string' || !Object.hasOwn(EVENT_TYPES, event_type)) return bad('Оберіть тип події.');
  if (typeof venue !== 'string' || !VENUES.includes(venue)) return bad('Оберіть залу або палац.');
  if (!isoDate(event_date) || (end_date != null && end_date !== '' && (!isoDate(end_date) || end_date < event_date))) {
    return bad('Перевірте дати початку й завершення події.');
  }
  if (status !== 'tentative' && status !== 'confirmed') return bad('Оберіть статус події.');
  for (const [key, max] of Object.entries({client_name:160, phone:50, email:254, notes:2000})) {
    const value = b[key];
    if (value != null && (typeof value !== 'string' || value.length > max || value.includes('\0'))) {
      return bad('Перевірте контакти та примітку.');
    }
  }
  const email = optional(b.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad('Перевірте адресу пошти.');
  if ([b.guests_count, b.price_total].some(v => v != null && typeof v !== 'number' && typeof v !== 'string')) {
    return bad('Перевірте кількість гостей та вартість.');
  }
  const guests = String(b.guests_count ?? '').trim();
  const price = String(b.price_total ?? '').trim();
  if (guests && !/^[1-9]\d{0,4}$/.test(guests)) return bad('Вкажіть кількість гостей цілим додатним числом.');
  if (price && !/^\d{1,9}$/.test(price)) return bad('Вкажіть вартість у цілих гривнях.');

  const row = {
    id: b.requestId.toLowerCase(), event_type, venue, event_date, status,
    end_date: isoDate(end_date) && end_date !== event_date ? end_date : null,
    client_name: optional(b.client_name), phone: optional(b.phone), email, notes: optional(b.notes),
    guests_count: guests ? Number(guests) : null, price_total: price ? Number(price) : null,
    created_by: staff.email,
  };
  try {
    const db = createAdminClient();
    // Both dates of an event count. A null end means it lasts one day.
    const conflict = await db.from('event_bookings').select('id,event_date,end_date,status,code')
      .eq('venue', venue).in('status', ['tentative', 'confirmed']).neq('id', row.id)
      .lte('event_date', row.end_date || event_date)
      .or(`event_date.gte.${event_date},end_date.gte.${event_date}`)
      .order('event_date').order('id');
    if (conflict.error) return failed();
    const clashes = conflict.data || [];
    if (clashes.length) {
      // An event may share a date if staff verified separate time slots.
      // Require another confirmation if the set of conflicts changes.
      const review = createHash('sha256').update(JSON.stringify([row, clashes])).digest('hex');
      if (b.review !== review) {
        const dates = clashes.slice(0, 3).map(c => {
          const start = day(c.event_date);
          return c.code + ' · ' + (c.end_date && c.end_date !== c.event_date
            ? `з ${start} до ${day(c.end_date)} включно` : start);
        });
        if (clashes.length > 3) dates.push(`ще ${clashes.length - 3}`);
        return opsJson({review, error: `${venue} · Збіг дат (${dates.join(', ')}). Оберіть інше місце або перевірте години проведення.`}, 409);
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await db.from('event_bookings').insert({
        ...row, code: generateEventCode(), created_by_name: staff.fullName,
      });
      if (!error) {
        if (row.status === 'confirmed') {
          await notifyStaffActivity('Нову подію підтверджено', 'events', 'event:' + row.id + ':create', { day: row.event_date }).catch(() => {});
        }
        return opsJson({ id: row.id });
      }
      if (error.code !== '23505') return failed();
      // Distinguish a repeated submission from a rare generated code collision.
      const existing = await db.from('event_bookings').select('*').eq('id', row.id).maybeSingle();
      if (existing.error) return failed();
      const prior = existing.data;
      if (prior) {
        const matches = Object.entries(row).every(([key, value]) => prior[key] === value ||
          (typeof value === 'number' && typeof prior[key] === 'string' && Number(prior[key]) === value));
        if (matches) return opsJson({ id: row.id });
        return opsJson({ error: 'Цей запит уже збережено з іншими даними. Відкрийте запис у журналі.' }, 409);
      }
    }
    return failed();
  } catch { return failed(); }
}
