import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { liqpaySignature } from '@/lib/liqpay';
import { createAdminClient } from '@/lib/supabase/admin';
import { notifyAdmin, roomBookingMessage } from '@/lib/notify';
import { notifyDevices } from '@/lib/apns';
import { categoryById } from '@/lib/rooms';
import { sendGuestEmail } from '@/lib/email';
import { fmtDate } from '@/lib/dates';

export const dynamic = 'force-dynamic';

// POST /api/rooms/payment/callback — серверний колбек LiqPay для номерів.
export async function POST(req: Request) {
  const form = await req.formData();
  const data = String(form.get('data') || '');
  const signature = String(form.get('signature') || '');

  if (!data || !signature || liqpaySignature(data) !== signature) {
    return NextResponse.json({ error: 'Bad signature' }, { status: 400 });
  }

  let payload: any;
  try {
    payload = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
  } catch {
    return NextResponse.json({ error: 'Bad data' }, { status: 400 });
  }

  const orderId = payload.order_id as string;
  const status = payload.status as string;
  const paidStatuses = ['success', 'sandbox', 'wait_accept'];

  const supabase = createAdminClient();

  if (paidStatuses.includes(status)) {
    const { error: paymentSaveError } = await supabase.from('room_bookings').update({ paid: true }).eq('code', orderId);
    // Сповіщення адміну (тихо пропускається, якщо Telegram не налаштований).
    const { data: b } = await supabase
      .from('room_bookings')
      .select('code, name, phone, email, room, category, check_in, check_out, nights, guests, extra_bed, amount')
      .eq('code', orderId)
      .maybeSingle();
    if (b) {
      const row = b as any;
      const catTitle = categoryById(row.category)?.title || row.category;
      await notifyAdmin(
        roomBookingMessage({
          ...row,
          categoryTitle: catTitle,
        })
      );
      if (!paymentSaveError) {
        const collapseId = createHash('sha256').update('paid-room:' + row.code).digest('hex');
        await notifyDevices('Нове бронювання готелю', 'Деталі доступні після входу.', {
          destination:'ops_calendar',hotel:'manor',day:row.check_in,collapseId,
        });
      }

      // Лист гостю. Помилка тут не має впливати на бронювання — воно вже оплачене.
      if (row.email) {
        const res = await sendGuestEmail({
          to: row.email,
          subject: `Бронювання підтверджено · ${row.code}`,
          heading: 'Готель · підтвердження бронювання',
          intro: `Вітаємо, ${row.name}! Ваше бронювання оплачене й підтверджене. Чекаємо на вас.`,
          code: row.code,
          rows: [
            { label: 'Номер', value: `${catTitle} · №${row.room}` },
            { label: 'Заїзд', value: fmtDate(row.check_in) },
            { label: 'Виїзд', value: fmtDate(row.check_out) },
            { label: 'Ночей', value: String(row.nights) },
            { label: 'Гостей', value: String(row.guests) + (row.extra_bed ? ' · дод. ліжко' : '') },
          ],
          amount: row.amount,
          footerNote:
            'Заїзд — з 14:00, виїзд — до 12:00. Покажіть код бронювання на рецепції. ' +
            'Якщо плани зміняться, зателефонуйте нам.',
        });
        if (!res.ok) console.error('Email не надіслано:', res.error);
      }
    }
  } else if (['failure', 'error', 'reversed'].includes(status)) {
    await supabase
      .from('room_bookings')
      .update({ status: 'cancelled' })
      .eq('code', orderId)
      .eq('paid', false);
  }

  return NextResponse.json({ ok: true });
}
