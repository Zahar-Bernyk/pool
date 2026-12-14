import {journalPageSize, type RecordRow} from './types';

export const dayTitles = {
  departure:'Виїзди', arrival:'Заїзди', event:'Події', order:'Замовлення',
  stay:'Проживають', pool:'Басейн'
} as const;
export type DayGroup = keyof typeof dayTitles;
const numeric = new Intl.Collator('uk', {numeric:true, sensitivity:'base'});

function bucket(row: RecordRow, day: string): DayGroup {
  if (row.source === 'internal' || row.source === 'online') {
    if (row.end_date === day) return 'departure';
    if (row.start_date === day) return 'arrival';
    return 'stay';
  }
  return row.source;
}

export function makeAgenda(records: RecordRow[], day:string) {
  const groups = new Map<DayGroup,RecordRow[]>();
  for (const row of records) {
    const group = bucket(row,day);
    const list = groups.get(group) ?? [];
    list.push(row);
    groups.set(group,list);
  }
  return (Object.keys(dayTitles) as DayGroup[]).flatMap(key=>{
    const items = groups.get(key);
    if (!items?.length) return [];
    items.sort((a,b)=>numeric.compare(a.hotel ?? '',b.hotel ?? '') ||
      numeric.compare(a.title,b.title) || numeric.compare(a.client_name ?? '',b.client_name ?? ''));
    return [{key,items}];
  });
}

export type TodayPage={rows:RecordRow[];total:number;today:string};

// Arrival rows can fall after a full page of earlier check-ins. Read every
// page of today's filtered selection before computing the section counts.
export async function readToday(load:(page:number)=>Promise<TodayPage>):Promise<TodayPage> {
  for (let attempt=0;attempt<2;attempt++) {
    const first=await load(0);
    const records=[...first.rows];
    for (let page=1;records.length===page*journalPageSize && records.length<first.total;page++) {
      const part=await load(page);
      if (part.today!==first.today || part.total!==first.total) break;
      records.push(...part.rows);
    }
    if (records.length===first.total && new Set(records.map(r=>r.source+':'+r.id)).size===first.total)
      return {...first,rows:records};
  }
  throw Error('Список змінився під час завантаження. Оновіть журнал.');
}
