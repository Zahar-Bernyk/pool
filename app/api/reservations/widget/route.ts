import { getStaff } from '@/lib/events/auth';
import { journalHostAllowed } from '@/lib/reservations/auth';
import { journalHost } from '@/lib/reservations/types';
import { opsInput, opsJson } from '@/lib/ops/server';
import { isHotel } from '@/lib/ops/types';
import { issueWidgetGrant, readWidgetGrant, widgetSummary } from '@/lib/ops/widget-summary';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const unavailable = () => opsJson({error: 'Не вдалося оновити дані віджета.'}, 503);
const unauthorized = () => opsJson({error: 'Відкрийте PMaietok і увійдіть у робочий акаунт.'}, 401);

// Only the signed-in app can mint a grant. WidgetKit never needs a staff session.
export async function POST(req: Request) {
  if (!journalHostAllowed()) return opsJson({error: 'Недоступно.'}, 404);
  if (req.headers.get('origin') !== 'https://' + journalHost) return opsJson({error: 'Некоректне джерело запиту.'}, 403);
  try {
    if (!/^Bearer [^\s,]+$/i.test(req.headers.get('authorization') || '')) return unauthorized();
    const staff = await getStaff(req, true);
    if (!staff) return unauthorized();
    const input = await opsInput(req, 256);
    if (!input || Object.keys(input).length || new URL(req.url).search ||
        req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return opsJson({error: 'Некоректний запит віджета.'}, 400);
    }
    return opsJson(issueWidgetGrant(staff.email));
  } catch {
    return unavailable();
  }
}

export async function GET(req: Request) {
  if (!journalHostAllowed()) return opsJson({error: 'Недоступно.'}, 404);
  try {
    const email = readWidgetGrant(req.headers.get('authorization'));
    if (!email) return unauthorized();
    const params = new URL(req.url).searchParams;
    const hotel = params.get('hotel');
    if (!isHotel(hotel) || Array.from(params.keys()).length !== 1) {
      return opsJson({error: 'Виберіть готель.'}, 400);
    }
    const snapshot = await widgetSummary(email, hotel);
    return snapshot ? opsJson(snapshot) : unauthorized();
  } catch {
    return unavailable();
  }
}
