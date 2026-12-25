import { NextResponse } from 'next/server';
import { getAdminEmail } from '@/lib/supabase/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { ALL_ROOMS } from '@/lib/rooms';

export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeWeekdays(input: unknown): number[] | null {
  if (!Array.isArray(input)) return null;
  const set = new Set<number>();
  for (const v of input) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 6) set.add(n);
  }
  return set.size > 0 ? Array.from(set).sort() : null;
}

// Закриття номерів готелю. room = null → закрито ВЕСЬ готель на ці дати.

// GET /api/rooms/closures
export async function GET() {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('room_closures')
    .select('*')
    .order('start_date', { ascending: true });

  if (error) return NextResponse.json({ error: 'Не вдалося виконати запит. Спробуйте пізніше.' }, { status: 500 });
  return NextResponse.json({ closures: data || [] });
}

// POST /api/rooms/closures  { room: number|null, start_date, end_date?, note? }
export async function POST(req: Request) {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad JSON' }, { status: 400 });
  }

  const start = String(body?.start_date || '');
  const end = String(body?.end_date || start);
  const note = body?.note ? String(body.note).slice(0, 200) : null;

  const roomRaw = body?.room;
  const room = roomRaw === null || roomRaw === '' || roomRaw === undefined ? null : Number(roomRaw);
  const weekdays = normalizeWeekdays(body?.weekdays);

  if (!DATE_RE.test(start) || !DATE_RE.test(end) || end < start) {
    return NextResponse.json({ error: 'Некоректний діапазон дат' }, { status: 400 });
  }
  if (room !== null && !ALL_ROOMS.includes(room)) {
    return NextResponse.json({ error: 'Невідомий номер' }, { status: 400 });
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from('room_closures')
    .insert({ room, start_date: start, end_date: end, note, weekdays });

  if (error) return NextResponse.json({ error: 'Не вдалося виконати запит. Спробуйте пізніше.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}

// DELETE /api/rooms/closures?id=uuid
export async function DELETE(req: Request) {
  const admin = await getAdminEmail();
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const id = new URL(req.url).searchParams.get('id') || '';
  if (!id) return NextResponse.json({ error: 'No id' }, { status: 400 });

  const supabase = createAdminClient();
  const { error } = await supabase.from('room_closures').delete().eq('id', id);
  if (error) return NextResponse.json({ error: 'Не вдалося виконати запит. Спробуйте пізніше.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
