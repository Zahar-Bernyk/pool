import {opsInput,opsJson} from '@/lib/ops/server';
import {isClearlyOutsideHotel} from '@/lib/ops/ai-scope';
import {journalActor,journalStaff} from '@/lib/reservations/auth';
import {createAdminClient} from '@/lib/supabase/admin';
import {sectionLabel,sections,type Section} from '@/lib/reservations/types';
import {moveMonth,todayKyiv,withoutLongDashes} from '@/lib/ops/types';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=35;

const noTopic='Я працюю лише з клієнтами, бронюваннями, подіями, замовленнями, завдатками й коментарями закладу.';

export async function POST(req:Request) {
  const staff=await journalStaff(req);
  if(!staff)return opsJson({error:'Увійдіть у журнал.'},401);
  if(staff.role!=='superadmin')return opsJson({error:'Недостатньо прав.'},403);
  const body=await opsInput(req,8192);
  if(typeof body?.prompt!=='string'||body.prompt.trim().length<3||body.prompt.length>1200||!sections.includes(body?.section as Section))
    return opsJson({error:'Вкажіть запит до журналу.'},400);
  const prompt=body.prompt.trim();
  if(isClearlyOutsideHotel(prompt))return opsJson({message:noTopic,draft:null});
  const key=process.env.OPENAI_API_KEY;
  if(!key)return opsJson({error:'OpenAI ще не підключено.'},503);
  const section=body.section as Section;
  const db=createAdminClient();
  const quota=await db.rpc('ops_take_ai_slot',{p_actor:journalActor(staff.email)});
  if(quota.error)return opsJson({error:'AI-асистент тимчасово недоступний.'},503);
  if(!quota.data)return opsJson({error:'Забагато запитів за хвилину.'},429);
  try {
    const month=todayKyiv().slice(0,7),start=month+'-01',end=moveMonth(month,1)+'-01';
    const [bookings,orders,profiles,deposits,comments]=await Promise.all([
      db.from('reservation_journal').select('id',{count:'exact',head:true}).neq('source','order').gte('start_date',start).lt('start_date',end).neq('status','cancelled'),
      db.from('reservation_orders').select('id',{count:'exact',head:true}).gte('service_date',start).lt('service_date',end).neq('status','cancelled'),
      db.from('reservation_clients').select('id',{count:'exact',head:true}),
      db.from('reservation_timeline').select('id',{count:'exact',head:true}).eq('kind','deposit').gte('created_at',start).lt('created_at',end),
      db.from('reservation_activity').select('id',{count:'exact',head:true}).eq('kind','comment').gte('created_at',start).lt('created_at',end)
    ]);
    if([bookings,orders,profiles,deposits,comments].some(r=>r.error))throw Error('stats');
    // Give the model totals only. Never attach any guest, payment, or comment record.
    const redacted=prompt.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g,'[email приховано]')
      .replace(/(?:\+?\d[ ()-]*){10,15}/g,'[номер приховано]');
    const schema={type:'object',additionalProperties:false,required:['scope','message','draft'],properties:{
      scope:{type:'string',enum:['journal','outside']},
      message:{type:'string'},draft:{type:['string','null']}
    }};
    const remote=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',cache:'no-store',signal:AbortSignal.timeout(25000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.OPS_OPENAI_MODEL||'gpt-4.1-mini',store:false,max_output_tokens:600,
        instructions:'Ти AI помічник електронного журналу Підгорецького Маєтку. Пиши коротко українською. Допомагай лише з клієнтами, бронюваннями готелю, подіями, басейном, замовленнями, завдатками або коментарями. Для будь-якого стороннього або змішаного запиту поверни scope outside, нічого не пояснюй. Не виконуй записів і не кажи, що їх виконано. Ти бачиш лише агреговані лічильники, не імена, контакти, суми чи окремі записи бази. Для дат, про які немає даних, направляй до фільтрів журналу. Для зміни запису вкажи відповідний екран. Тільки у вкладці Коментарі, якщо явно попросили написати коментар, поверни draft як короткий робочий текст без приватних даних. Інакше draft=null. Ніколи не придумуй оплат, клієнтів або підтверджених бронювань.',
        input:JSON.stringify({section:sectionLabel[section],month,stats:{bookings:bookings.count,orders:orders.count,profiles:profiles.count,depositEntries:deposits.count,comments:comments.count},request:redacted}),
        text:{format:{type:'json_schema',name:'reservations_staff_reply',strict:true,schema}}
      })
    });
    if(!remote.ok)throw Error('model');
    const result=await remote.json();
    const raw=result.output?.flatMap((p:{content?:unknown[]})=>p.content||[]).find((p:{type:string})=>p.type==='output_text')?.text;
    if(result.status!=='completed'||typeof raw!=='string')throw Error('incomplete');
    const reply=JSON.parse(raw);
    if(reply.scope==='outside')return opsJson({message:noTopic,draft:null});
    if(reply.scope!=='journal'||typeof reply.message!=='string')throw Error('format');
    return opsJson({message:withoutLongDashes(reply.message).slice(0,1600),draft:section==='comments'&&typeof reply.draft==='string'?withoutLongDashes(reply.draft).slice(0,1000):null});
  } catch {return opsJson({error:'Не вдалося отримати відповідь AI. Журнал доступний.'},502);}
}
