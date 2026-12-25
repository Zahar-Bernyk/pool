import { notifyStaffActivity } from '@/lib/ops/notifications';
import { NextResponse } from 'next/server';
import { getAdminEmail } from '@/lib/supabase/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { createRoomBooking } from '@/lib/room-booking-service';

export const dynamic = 'force-dynamic';

// GET /api/rooms/bookings — усі підтверджені (оплачені) бронювання номерів (адмін).
export async function GET() {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('room_bookings')
    .select('*')
    .eq('status', 'active')
    // Оплачені + ручні неоплачені (гість платить на місці)
    .or('paid.eq.true,manual.eq.true')
    .order('check_in', { ascending: true });

  if (error) return NextResponse.json({ error: 'Не вдалося виконати запит. Спробуйте пізніше.' }, { status: 500 });
  return NextResponse.json({ bookings: data || [] });
}

// POST /api/rooms/bookings — ручне бронювання номера персоналом (одразу оплачене).
export async function POST(req: Request) {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad JSON' }, { status: 400 });
  }

  const paid = (body as { paid?: unknown }).paid !== false;
  (body as { manual?: boolean }).manual = true;
  const result = await createRoomBooking(body as never, paid);
  if (!result.ok) {
    const status = result.error === 'INVALID' ? 400 : 409;
    return NextResponse.json(result, { status });
  }
  if (result.booking.status === 'active' && (result.booking.manual || result.booking.paid)) {
    await notifyStaffActivity('Нове бронювання номера', 'ops_calendar', 'room:' + result.booking.id + ':create',
      { hotel: 'manor', day: result.booking.check_in }).catch(() => {});
  }
  return NextResponse.json(result);
}
