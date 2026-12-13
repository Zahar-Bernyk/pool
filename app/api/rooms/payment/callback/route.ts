import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { liqpayConfigured, liqpaySignature } from '@/lib/liqpay';
import { createAdminClient } from '@/lib/supabase/admin';
import { notifyAdmin, roomBookingMessage } from '@/lib/notify';
import { notifyDevices } from '@/lib/apns';
import { categoryById } from '@/lib/rooms';
import { isValidEmail } from '@/lib/email-check';
import { sendRoomConfirmation } from '@/lib/room-confirmation-delivery';
import type { RoomConfirmation } from '@/lib/room-confirmation-template';

export const dynamic = 'force-dynamic';
export const maxDuration = 25;

type Booking = RoomConfirmation & {
  id: string; phone: string; paid: boolean; status: string; manual: boolean | null;
};
type Delivery = { email: string; started_at: string | null; sent_at: string | null; receipt: RoomConfirmation | null };
const fields = 'id, code, name, phone, room, category, check_in, check_out, nights, guests, extra_bed, amount, paid, status, manual';
const deliveryFields = 'email, started_at, sent_at, receipt';
const retriesUntil = 23 * 60 * 60 * 1000; // stay within the provider’s 24h deduplication window
const done = () => NextResponse.json({ ok: true });
const retry = () => NextResponse.json({ error: 'Processing unavailable' }, { status: 503 });

/** Lossless enough for two-decimal currency amounts, without coercing null/boolean. */
function minorUnits(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export async function POST(req: Request) {
  if (!liqpayConfigured()) return retry();
  let payload: Record<string, unknown>;
  try {
    if (Number(req.headers.get('content-length') || 0) > 32768) throw new Error();
    const form = await req.formData();
    const data = form.get('data');
    const signature = form.get('signature');
    if (typeof data !== 'string' || data.length > 16384 || typeof signature !== 'string') throw new Error();
    const actual = Buffer.from(signature);
    // Checkout uses the existing LiqPay v3 integration.
    const expected = Buffer.from(liqpaySignature(data));
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error();
    payload = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
  } catch {
    return NextResponse.json({ error: 'Invalid callback' }, { status: 400 });
  }

  const code = payload.order_id, status = payload.status;
  if (typeof code !== 'string' || !/^HR-[A-Z0-9]{3,12}$/.test(code) || typeof status !== 'string'
    || payload.public_key !== process.env.LIQPAY_PUBLIC_KEY) {
    return NextResponse.json({ error: 'Invalid order' }, { status: 400 });
  }

  // Ignore intermediate and test events. A wait_accept payment has been
  // charged but is not final, so protect the existing hold from expiry.
  if (!['success', 'wait_accept', 'failure', 'error', 'reversed'].includes(status)) return done();
  const db = createAdminClient();
  const original = await db.from('room_bookings').select(fields).eq('code', code).maybeSingle<Booking>();
  if (original.error) return retry();
  if (!original.data || original.data.manual) return done();
  let row: Booking = original.data;

  if (status !== 'success' && status !== 'wait_accept') {
    const update = await db.from('room_bookings').update({ status: 'cancelled', liqpay_waiting: false })
      .eq('id', row.id).eq('status', 'active').eq('paid', false);
    return update.error ? retry() : done();
  }

  if (payload.currency !== 'UAH' || payload.action !== 'pay'
    || minorUnits(payload.amount) === null || minorUnits(payload.amount) !== minorUnits(row.amount)) {
    console.error('Room payment does not match its order', { code });
    return NextResponse.json({ error: 'Payment does not match order' }, { status: 400 });
  }
  if (row.status !== 'active') {
    if (status === 'success') {
      // Do not reinstate an expired or cancelled reservation. Its room may
      // already be assigned to a different guest.
      console.error('Paid room order is not active; manual reconciliation needed', { code });
      await notifyAdmin(`Увага: LiqPay підтвердив оплату скасованого бронювання ${code}. Перевірте бронювання та платіж.`);
    }
    return done();
  }
  if (status === 'wait_accept') {
    const hold = await db.from('room_bookings').update({ liqpay_waiting: true })
      .eq('id', row.id).eq('status', 'active').eq('paid', false);
    return hold.error ? retry() : done();
  }

  const paid = await db.from('room_bookings').update({ paid: true, liqpay_waiting: false })
    .eq('id', row.id).eq('status', 'active').eq('paid', false).eq('amount', row.amount)
    .select(fields).maybeSingle<Booking>();
  if (paid.error) return retry();
  if (paid.data) row = paid.data;
  else {
    const latest = await db.from('room_bookings').select(fields).eq('id', row.id).maybeSingle<Booking>();
    if (latest.error) return retry();
    if (!latest.data?.paid || latest.data.status !== 'active') {
      console.error('Room payment could not confirm its booking; manual reconciliation needed', { code });
      if (latest.data) await notifyAdmin(`Увага: LiqPay підтвердив ${code}, але номер не вдалося підтвердити автоматично.`);
      return done();
    }
    row = latest.data;
  }

  // Only the request that transitioned the booking to paid notifies staff.
  const staff = paid.data ? (() => {
    const categoryTitle = categoryById(row.category)?.title || row.category;
    return Promise.allSettled([
      notifyAdmin(roomBookingMessage({ ...row, categoryTitle })),
      notifyDevices('Бронювання готелю', `${row.name} · ${categoryTitle} №${row.room} · ${row.amount} грн`),
    ]);
  })() : Promise.resolve();

  const send = async () => {
    const {id, code, name, room, category, check_in, check_out, nights, guests, extra_bed, amount} = row;
    const initial = await db.from('room_booking_confirmations').select(deliveryFields)
      .eq('booking_id', id).maybeSingle<Delivery>();
    if (initial.error) return retry();
    let delivery = initial.data;
    if (!delivery || !isValidEmail(delivery.email)) {
      console.warn('No recipient on paid room booking', { code });
      return done();
    }
    if (delivery.sent_at) return done();

    if (!delivery.started_at) {
      const start = await db.from('room_booking_confirmations').update({
        started_at: new Date().toISOString(),
        // Keep retries consistent even if staff later modifies the booking.
        receipt: {code, name, room, category, check_in, check_out, nights, guests, extra_bed, amount},
      }).eq('booking_id', id).is('started_at', null).select(deliveryFields).maybeSingle<Delivery>();
      if (start.error || !start.data) return retry();
      delivery = start.data;
    }
    const started = Date.parse(delivery.started_at || '');
    if (!Number.isFinite(started) || !delivery.receipt || Date.now() - started >= retriesUntil) {
      console.error('Room confirmation requires delivery review after its retry window', { code });
      return done();
    }
    if (!(await sendRoomConfirmation({ ...delivery.receipt, id, email: delivery.email }))) return retry();
    const saved = await db.from('room_booking_confirmations').update({ sent_at: new Date().toISOString() })
      .eq('booking_id', id).is('sent_at', null);
    return saved.error ? retry() : done();

  };
  try {
    const [response] = await Promise.all([send(), staff]);
    return response;
  } catch {
    console.error('Could not finish the room confirmation', { code });
    return retry();
  }
}
