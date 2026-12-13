import { createClient } from '@supabase/supabase-js';
import { getStaff } from '@/lib/events/auth';
import { journalActor, journalHostAllowed } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { opsInput, opsJson } from '@/lib/ops/server';
import { isoDate, uuidPattern } from '@/lib/ops/types';
import { notifyStaffActivity } from '@/lib/ops/notifications';

export const dynamic = 'force-dynamic';

// Legacy iOS bookings are committed directly under Supabase RLS. A signal
// cannot create a booking, override a recipient or supply any push copy.
export async function POST(req: Request) {
  if (!journalHostAllowed()) return opsJson({ok:false}, 404);
  const authorization = req.headers.get('authorization');
  if (!authorization || !/^Bearer \S+$/i.test(authorization)) return opsJson({ok:false}, 401);
  const staff = await getStaff(req, true);
  if (!staff) return opsJson({ok:false}, 401);
  const input = await opsInput(req, 1024);
  if (!input || Object.keys(input).some(k => !['kind','action','reference'].includes(k))) {
    return opsJson({ok:false}, 400);
  }
  const { kind, action, reference } = input;
  if ((kind !== 'pool' && kind !== 'room') ||
      (action !== 'create' && action !== 'edit' && action !== 'cancel') ||
      typeof reference !== 'string' ||
      (action === 'create' ? kind !== 'pool' || !/^PM-[A-Z]{6}$/.test(reference) : !uuidPattern.test(reference))) {
    return opsJson({ok:false}, 400);
  }
  try {
    // Only the shared quota function is privileged. Booking lookup uses the
    // same bearer and row visibility as the initiating phone.
    const quota = await createAdminClient().rpc('ops_take_ai_slot', {
      p_actor: journalActor('mobile-activity:' + staff.email.toLowerCase()),
    });
    if (quota.error) return opsJson({ok:false}, 503);
    if (!quota.data) return opsJson({ok:false}, 429);
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
      global: {
        headers: { Authorization: authorization },
        fetch: (url, init) => fetch(url, {...init, cache:'no-store'}),
      },
    });
    const query = kind === 'room'
      ? db.from('room_bookings').select('id,status,paid,manual,created_at,check_in')
      : db.from('bookings').select('id,status,paid,manual,created_at,date');
    const { data: row, error } = await query.eq(action === 'create' ? 'code' : 'id', reference).maybeSingle();
    if (error) return opsJson({ok:false}, 503);
    if (!row || (!row.paid && !row.manual) || row.status !== (action === 'cancel' ? 'cancelled' : 'active')) {
      return opsJson({ok:false}, 404);
    }
    if (action === 'create') {
      const age = Date.now() - Date.parse(row.created_at);
      if (!Number.isFinite(age) || age < -60000 || age > 5 * 60000) return opsJson({ok:false}, 404);
    }
    const day = 'check_in' in row ? row.check_in : row.date;
    if (!isoDate(day)) return opsJson({ok:false}, 503);
    // Suppress replays without hiding later edits to the same reservation.
    const key = ['mobile',kind,row.id,action].join(':') +
      (action === 'edit' ? ':' + day + ':' + Math.floor(Date.now()/60000) : '');
    if (kind === 'room') {
      await notifyStaffActivity(action === 'cancel' ? 'Бронювання номера скасовано' : 'Бронювання номера оновлено',
        'ops_calendar', key, {hotel:'manor',day});
    } else {
      const title = action === 'create' ? 'Нове бронювання басейну'
        : action === 'cancel' ? 'Бронювання басейну скасовано' : 'Бронювання басейну оновлено';
      await notifyStaffActivity(title, 'pool', key, {day});
    }
    return opsJson({ok:true});
  } catch {
    return opsJson({ok:false}, 503);
  }
}
