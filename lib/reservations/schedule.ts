import type { createAdminClient } from '@/lib/supabase/admin';
import { EVENT_TYPES, VENUES } from '@/lib/events/filter';
import { isHotel, monthValid, moveMonth } from '@/lib/ops/types';
import { journalPageSize, sources } from './types';

export const recordFields='source,id,category,hotel,title,code,start_date,end_date,status,client_name,phone,email,note,total_minor,online_paid_minor,client_id';

const periods=['active','current','upcoming','archive'];
const filters=[...sources,'hotel','wedding','banquet'];
const venueKeys=['hall1','hall2','hall3','palace'];
const ended='(completed,cancelled,used)';

// A stay remains on the desk through departure day. Single-day services use
// start_date when end_date is null. Apply this before count, sort and pagination.
const endsOnOrAfter=(day:string)=>`end_date.gte.${day},and(end_date.is.null,start_date.gte.${day})`;

export function scheduleQuery(db:ReturnType<typeof createAdminClient>, params:URLSearchParams,
                              today:string, search:string, page:number) {
  const period=params.get('period')||'active';
  const filter=params.get('section')==='orders'?'order':params.get('filter');
  const month=params.get('month');
  const hotel=params.get('hotel');
  const venue=params.get('venue');
  if(!periods.includes(period)||(filter&&!filters.includes(filter))||(month&&!monthValid(month))
    ||(hotel&&!isHotel(hotel))||(venue&&venue!=='other'&&!venueKeys.includes(venue)))return null;

  let query=db.from('reservation_journal').select(recordFields,{count:'exact'});
  if(period==='archive') {
    query=query.or(`status.in.${ended},end_date.lt.${today},and(end_date.is.null,start_date.lt.${today})`);
  } else {
    query=query.or(`status.is.null,status.not.in.${ended}`).or(endsOnOrAfter(today));
    if(period==='current')query=query.lte('start_date',today);
    if(period==='upcoming')query=query.gt('start_date',today);
  }
  if(month) {
    query=query.lt('start_date',moveMonth(month,1)+'-01').or(endsOnOrAfter(month+'-01'));
  }
  if(hotel)query=query.eq('hotel',hotel);
  if(filter==='hotel')query=query.in('source',['internal','online']);
  else if(filter==='wedding'||filter==='banquet') {
    // The view formats event titles as either the type or "type · venue".
    // Use only known labels in raw PostgREST expressions.
    const label=EVENT_TYPES[filter];
    query=query.eq('source','event').or(`title.eq.${label},title.like.${label} · *`);
  } else if(filter)query=query.eq('source',filter);
  if(venue) {
    if(!filter)query=query.eq('source','event');
    else if(!['event','wedding','banquet'].includes(filter))return null;
    if(venue==='other') {
      // An old generic "Банкетна зала" must not be assigned to a specific hall.
      for(const label of VENUES)query=query.not('title','ilike','% · '+label);
    } else query=query.ilike('title','% · '+VENUES[venueKeys.indexOf(venue)]);
  }
  if(search)query=query.ilike('search_text','%'+search+'%');
  const from=page*journalPageSize;
  return query.order('start_date',{ascending:period!=='archive'}).order('source').order('id')
    .range(from,from+journalPageSize-1);
}
