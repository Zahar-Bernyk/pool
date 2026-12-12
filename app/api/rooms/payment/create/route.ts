import { NextResponse } from 'next/server';
import { createRoomBooking } from '@/lib/room-booking-service';
import { normalizePhone, PHONE_HINT } from '@/lib/phone';
import { isValidEmail } from '@/lib/email-check';
import { emailConfigured } from '@/lib/email';
import { liqpayConfigured, buildLiqpayCheckout } from '@/lib/liqpay';

export const dynamic = 'force-dynamic';

// POST /api/rooms/payment/create — публічний. Створює бронювання номера.
// Спочатку зберігає email і резервує номер без позначки оплати.
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    const value = await req.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    body = value;
  } catch {
    return NextResponse.json({ error: 'Bad JSON' }, { status: 400 });
  }

  // Телефон обовʼязковий і має бути справжнім українським мобільним.
  const normPhone = normalizePhone(typeof body.phone === 'string' ? body.phone : '');
  if (!normPhone) {
    return NextResponse.json({ ok: false, error: 'BAD_PHONE', message: PHONE_HINT }, { status: 400 });
  }
  body.phone = normPhone;

  const email = typeof body.email === 'string' ? body.email.trim() : '';
  if (!isValidEmail(email)) {
    return NextResponse.json(
      { ok: false, error: 'BAD_EMAIL', message: 'Вкажіть коректну електронну пошту для підтвердження бронювання.' },
      { status: 400 },
    );
  }

  if (!liqpayConfigured() || !emailConfigured()) {
    return NextResponse.json(
      { ok: false, error: 'CHECKOUT_UNAVAILABLE', message: 'Онлайн-оплата тимчасово недоступна. Зателефонуйте до готелю, щоб забронювати номер.' },
      { status: 503 },
    );
  }
  const site = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, '') || 'https://www.pidgoretskyymaietok.com';
  const result = await createRoomBooking({
    name: typeof body.name === 'string' ? body.name : '',
    phone: normPhone,
    category: typeof body.category === 'string' ? body.category : '',
    check_in: typeof body.check_in === 'string' ? body.check_in : '',
    check_out: typeof body.check_out === 'string' ? body.check_out : '',
    guests: typeof body.guests === 'number' ? body.guests : 1,
    extra_bed: body.extra_bed === true,
  }, false, email);
  if (!result.ok) {
    if (result.error === 'DB') {
      console.error('Room checkout could not save the reservation');
      return NextResponse.json({ ok: false, error: 'DB', message: 'Не вдалося підготувати бронювання. Спробуйте ще раз.' }, { status: 503 });
    }
    return NextResponse.json(result, { status: result.error === 'INVALID' ? 400 : 409 });
  }

  const b = result.booking;
  const checkout = buildLiqpayCheckout({
    amount: b.amount,
    orderId: b.code,
    description: `Підгорецький Маєток · Готель · Номер ${b.room} · ${b.code}`,
    resultUrl: `${site}/hotel?paid=${b.code}&t=${b.id}`,
    serverUrl: `${site}/api/rooms/payment/callback`,
  });

  return NextResponse.json({
    ok: true,
    mode: 'liqpay',
    data: checkout.data,
    signature: checkout.signature,
  });
}
