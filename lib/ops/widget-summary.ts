import 'server-only';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { journalHost } from '@/lib/reservations/types';
import { isoDate, todayKyiv, type Hotel } from './types';

const lifetime = 7 * 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);
const validEmail = (value: unknown): value is string =>
  typeof value === 'string' && Buffer.byteLength(value) <= 320 && /^[^\s@]+@[^\s@]+$/u.test(value);

function summaryKey() {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || secret.length < 32) throw new Error('Missing widget configuration');
  // Domain separation also prevents grants from being exchanged across deployments.
  const context = ['pmaietok', 'widget:today:read:v1', journalHost, process.env.VERCEL_ENV || 'local'].join('|');
  return createHmac('sha256', secret).update(context).digest();
}

export function issueWidgetGrant(email: string) {
  if (!validEmail(email)) throw new Error('Invalid widget account');
  const expiresAt = now() + lifetime;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', summaryKey(), nonce);
  const data = cipher.update(JSON.stringify({email: email.toLowerCase(), expiresAt}));
  const grant = Buffer.concat([nonce, data, cipher.final(), cipher.getAuthTag()]).toString('base64url');
  return {grant, expiresAt};
}

export function readWidgetGrant(header: string | null): string | null {
  const encoded = /^PMWidget ([A-Za-z0-9_-]{40,1024})$/i.exec(header || '')?.[1];
  if (!encoded) return null;
  const data = Buffer.from(encoded, 'base64url');
  if (data.toString('base64url') !== encoded) return null;
  const key = summaryKey();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(-16));
    const clear = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
    const {email, expiresAt} = JSON.parse(clear.toString('utf8'));
    const time = now();
    if (!validEmail(email) || !Number.isSafeInteger(expiresAt) || expiresAt <= time || expiresAt > time + lifetime) return null;
    return email;
  } catch {
    return null;
  }
}

type Stay = {room: number; check_in: string; check_out: string; kind: 'booking' | 'closed'};

export async function widgetSummary(email: string, hotel: Hotel) {
  const db = createAdminClient();
  // Access can be revoked immediately, even while the extension holds a valid grant.
  const staff = await db.from('staff_roles').select('role,active').eq('email', email).maybeSingle();
  if (staff.error) throw new Error('Widget access check failed');
  if (staff.data?.active !== true || !['admin', 'superadmin'].includes(staff.data.role)) return null;

  const day = todayKyiv();
  const [catalog, internal, website] = await Promise.all([
    db.from('ops_rooms').select('number', {count: 'exact'}).eq('hotel', hotel),
    db.from('ops_entries').select('room,check_in,check_out,kind', {count: 'exact'})
      .eq('hotel', hotel).eq('status', 'active').lte('check_in', day).gte('check_out', day),
    hotel === 'manor'
      ? db.from('room_bookings').select('room,check_in,check_out', {count: 'exact'})
          .eq('status', 'active').lte('check_in', day).gte('check_out', day)
      : null,
  ]);
  // Never show a partial response as extra available rooms.
  for (const result of [catalog, internal, website]) {
    if (result && (result.error || !result.data || result.count !== result.data.length)) throw new Error('Incomplete widget data');
  }
  const rooms = new Set<number>((catalog.data || []).map(r => r.number));
  if (!rooms.size || rooms.size !== catalog.count || [...rooms].some(n => !Number.isSafeInteger(n) || n < 1)) {
    throw new Error('Missing widget catalog');
  }

  const busy = new Set<number>();
  let arrivals = 0, departures = 0;
  function count(stay: Stay) {
    const {room, check_in, check_out, kind} = stay;
    if (!rooms.has(room) || !isoDate(check_in) || !isoDate(check_out) || check_out <= check_in ||
        (kind !== 'booking' && kind !== 'closed')) throw new Error('Invalid widget data');
    if (check_in <= day && day < check_out) busy.add(room);
    if (kind === 'booking' && check_in === day) arrivals++;
    if (kind === 'booking' && check_out === day) departures++;
  }
  for (const entry of internal.data || []) count(entry);
  for (const entry of website?.data || []) count({...entry, kind: 'booking'});
  if (day !== todayKyiv()) throw new Error('Widget day changed');
  return {hotel, day, free: rooms.size - busy.size, total: rooms.size, arrivals, departures, updatedAt: now()};
}
