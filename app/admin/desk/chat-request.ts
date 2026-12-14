import { isBatchPrompt, type Plan } from '@/lib/ops/batch';
import { isoDate, normalizeChange, type Change, type Hotel } from '@/lib/ops/types';
import type { calendarAnswer } from '@/lib/ops/widgets';
import type { Section } from '@/lib/reservations/types';

export type Widget = NonNullable<ReturnType<typeof calendarAnswer>['widget']>;
type Review = { roomName: string; checkIn: string; checkOut: string; guests?: string[] };
export type Proposal = { change: Change; review: Review };
export type Answer = { message: string; previous?: string; widget?: Widget; proposal?: Proposal; plan?: Plan };
type ResponseBody = Partial<Plan> & {
  message: string; widget?: Widget; proposal?: Change; review?: Review; scope?: string;
};
export const calendarApi = '/api/reservations/calendar';

export function requestMode(prompt: string, journal: boolean, hasPhoto: boolean, group: boolean) {
  if (journal) return { path: '/api/reservations/ai', limit: 1200, min: 3 };
  // “Покажи список бронювань” is a read, not an import of a guest list.
  const listQuery = /^(?:покаж|знайд|перевір|вивед|дай |надай |які |хто |скільки |список (?:усіх |всіх )?(?:брон|заїз|виїз|гост))/iu.test(prompt);
  if (hasPhoto || group || (!listQuery && isBatchPrompt(prompt))) {
    return { path: calendarApi + '/plan', limit: 6000, min: hasPhoto ? 0 : 2 };
  }
  return { path: calendarApi + '/ai', limit: 1500, min: 2 };
}

export async function requestJson<T>(path: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(path, {
    cache: 'no-store', credentials: 'same-origin', signal,
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const json = await response.json().catch(() => null);
  if (response.status === 401) throw new Error('Сеанс завершився. Увійдіть ще раз.');
  if (!response.ok || !json) {
    throw new Error(json?.error || 'Немає відповіді від сервера. Спробуйте ще раз.');
  }
  return json;
}

export async function askChat(options: {
  hotel: Hotel; day: string; journal: boolean; prompt: string; group: boolean; photo: string;
  previous?: string; signal: AbortSignal;
}): Promise<Answer> {
  const { hotel, day, journal, prompt, group, photo, previous, signal } = options;
  const {path, limit, min} = requestMode(prompt, journal, !!photo, group);
  if (prompt.length > limit || prompt.length < min) throw new Error('Перевірте довжину повідомлення.');
  const section: Section = /замовлен/iu.test(prompt) ? 'orders' : /завдат|оплат/iu.test(prompt) ? 'payments'
    : /клієнт/iu.test(prompt) ? 'clients' : /коментар/iu.test(prompt) ? 'comments' : 'bookings';
  const context = { hotel, month: day.slice(0, 7), day, prompt };
  const plan = path === calendarApi + '/plan';
  const body = journal ? { prompt, section }
    : plan ? { ...context, photo: photo || undefined } : { ...context, previous, widgets: 'desk' };
  const result = await requestJson<ResponseBody & {draft?: string}>(path, signal, body);
  if (typeof result.message !== 'string') throw new Error('Не вдалося прочитати відповідь.');
  if (journal) return { message: [result.message, result.draft].filter(Boolean).join('\n\n') };
  if (plan) {
    const issues = result.issues ?? [];
    return result.lines?.length ? { message: result.message, plan: { lines: result.lines, issues } }
      : { message: [result.message, ...issues].join('\n') };
  }
  const answer: Answer = { message: result.message, previous: result.scope === 'hotel' ? prompt : undefined };
  if (result.widget?.hotel === hotel) answer.widget = result.widget;
  if (result.proposal) {
    const change = normalizeChange(result.proposal);
    const {review} = result;
    if (!change || !review?.roomName || !isoDate(review.checkIn) || !isoDate(review.checkOut)
        || (change.action === 'cancel' && !review.guests?.length)) {
      throw new Error('Не вдалося перевірити чернетку. Вкажіть номер, дати та імена гостей.');
    }
    answer.proposal = {change, review};
  }
  return answer;
}
