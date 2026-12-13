import 'server-only';
import {hotelNames, isHotel, isoDate} from './types';
import type {ShiftData} from './shift-check';

function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('Invalid shift count');
  return value;
}

const plural = new Intl.PluralRules('uk');
function quantity(n: number, one: string, few: string, many: string) {
  const form = plural.select(n);
  return n + ' ' + (form === 'one' ? one : form === 'few' ? few : many);
}

// OpenAI ranks eligible priorities. The app only receives a local sentence
// grounded in the same snapshot. No guest records, notes or model prose cross over.
export async function shiftAdvice(shift: ShiftData): Promise<string> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw Error('Shift advice unavailable');
  const {day, through} = shift;
  if (!isoDate(day) || !isoDate(through) || through < day) throw Error('Invalid shift dates');

  const choices = new Map<string, string>();
  const hotels = shift.hotels.map(({hotel, free, total, arrivals, departures}) => {
    if (!isHotel(hotel) || count(free) > count(total) || total === 0) throw Error('Invalid shift hotel');
    const label = hotelNames[hotel];
    if (count(arrivals)) choices.set(hotel + '_arrivals',
      `${label}. Сьогодні заплановано ${quantity(arrivals, 'заїзд', 'заїзди', 'заїздів')}. Варто звірити час прибуття з готовністю номерів.`);
    if (count(departures)) choices.set(hotel + '_departures',
      `${label}. Сьогодні заплановано ${quantity(departures, 'виїзд', 'виїзди', 'виїздів')}. Варто узгодити з покоївками черговість прибирання.`);
    if (free <= 1) choices.set(hotel + '_capacity',
      `${label}. Вільно ${free} з ${total}. Перед новим бронюванням варто перевірити наявність на всі ночі.`);
    return {hotel, free, total, arrivals, departures};
  });
  if (!hotels.length || new Set(hotels.map(h => h.hotel)).size !== hotels.length) throw Error('Invalid shift hotels');
  const events = count(shift.events);
  const orders = shift.orders === undefined ? undefined : count(shift.orders);
  if (events) choices.set('events', `На сьогодні заплановано ${quantity(events, 'подію', 'події', 'подій')}. Варто звірити час початку й готовність кожної зали.`);
  if (orders) choices.set('orders', `На сьогодні є ${quantity(orders, 'замовлення', 'замовлення', 'замовлень')}. Варто звірити час виконання в журналі з відповідальними працівниками.`);

  const urgent = shift.findings.filter(f => f.priority === 'urgent').length;
  const review = shift.findings.filter(f => f.priority === 'review').length;
  if (urgent) {
    choices.clear();
    choices.set('urgent', `Є ${quantity(urgent, 'термінове попередження', 'термінові попередження', 'термінових попереджень')}. Варто почати з найближчої дати й перевірити деталі в картці.`);
    if (urgent > 1) choices.set('triage', `Є кілька термінових попереджень (${urgent}). Варто розподілити перевірку між працівниками за датами.`);
  } else if (review) {
    choices.set('review', `Є ${quantity(review, 'пункт', 'пункти', 'пунктів')} для перевірки. Варто звірити найближчі записи перед передачею зміни.`);
  }
  if (!choices.size) choices.set('routine', 'Варто звірити завтрашні заїзди з планом підготовки номерів.');

  const response = await fetch('https://api.openai.com/v1/responses', {
    method:'POST', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(9000),
    headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json'},
    body:JSON.stringify({
      model:process.env.OPS_OPENAI_MODEL || 'gpt-4.1-mini', store:false, max_output_tokens:240,
      instructions:'Обери один пріоритет зміни адміністратора готелю з дозволених варіантів. Урахуй термінові попередження, ризик нестачі номерів, навантаження від заїздів і виїздів, події та замовлення. Лічильники попереджень охоплюють весь період, решта стосується сьогодні. Для кількох термінових попереджень urgent означає розпочати з найближчої дати, triage означає розподілити перевірку між працівниками, якщо є інші навантаження. Невказані дані невідомі. Не виконуй дій.',
      input:JSON.stringify({day, through, hotels, events, orders, urgent, review}),
      text:{format:{type:'json_schema', name:'shift_priority', strict:true, schema:{
        type:'object', additionalProperties:false, required:['priority'],
        properties:{priority:{type:'string', enum:Array.from(choices.keys())}}
      }}}
    })
  });
  if (!response.ok) throw Error('Shift advice unavailable');
  const result = await response.json();
  const raw = result.output?.flatMap((p:{content?:unknown[]}) => p.content || [])
    .find((p:{type?:string}) => p.type === 'output_text')?.text;
  if (result.status !== 'completed' || typeof raw !== 'string' || raw.length > 256) throw Error('Incomplete shift advice');
  let priority: unknown;
  try { priority = JSON.parse(raw)?.priority; } catch { throw Error('Invalid shift advice'); }
  const answer = typeof priority === 'string' && choices.get(priority);
  if (!answer) throw Error('Invalid shift advice');
  return answer;
}
