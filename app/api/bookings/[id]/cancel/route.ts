import { notifyStaffActivity } from '@/lib/ops/notifications';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminEmail } from '@/lib/supabase/auth';

export const dynamic = 'force-dynamic';

// POST /api/bookings/[id]/cancel — скасувати бронювання (тільки адмін).
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const supabase = createClient();
  const { data, error } = await supabase
    .from('bookings')
    .update({ status: 'cancelled' })
    .eq('id', params.id)
    .eq('status', 'active')
    .select('id,manual,paid,date').maybeSingle();

  if (error) return NextResponse.json({ error: 'Не вдалося виконати запит. Спробуйте пізніше.' }, { status: 500 });
  if (data?.manual || data?.paid) {
    await notifyStaffActivity('Бронювання басейну скасовано', 'pool', 'pool:' + data.id + ':cancel', { day: data.date }).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
