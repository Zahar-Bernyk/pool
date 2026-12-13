import { notifyStaffActivity } from '@/lib/ops/notifications';
import { opsInput,opsJson } from '@/lib/ops/server';
import { journalStaff } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { isoDate,todayKyiv,uuidPattern } from '@/lib/ops/types';
import { recordFields,scheduleQuery } from '@/lib/reservations/schedule';
import { sources,sections,statuses,minorUnits,methodLabel,journalPageSize,type Source } from '@/lib/reservations/types';

export const dynamic='force-dynamic';
const isId=(x:unknown):x is string=>typeof x==='string'&&uuidPattern.test(x);
const isSource=(x:unknown):x is Source=>sources.includes(x as Source);
const clean=(x:unknown,max:number)=>typeof x==='string'?x.trim().slice(0,max):'';
const bad=()=>opsJson({error:'Перевірте заповнені поля.'},400);
const failed=()=>opsJson({error:'Не вдалося завантажити журнал. Спробуйте пізніше.'},503);

export async function GET(req:Request) {
  const staff=await journalStaff(req);
  if(!staff)return opsJson({error:'Увійдіть у журнал.'},401);
  if(staff.role!=='superadmin')return opsJson({error:'Журнал контактів і оплат доступний супер­адміністратору.'},403);
  const p=new URL(req.url).searchParams;
  const db=createAdminClient();
  const readId=p.get('id'),source=p.get('source');
  try {
    if(readId&&source) {
      if(!isId(readId)||!isSource(source))return bad();
      const [record,activity,legacy,order]=await Promise.all([
        db.from('reservation_journal').select(recordFields).eq('source',source).eq('id',readId).maybeSingle(),
        db.from('reservation_activity').select('id,kind,amount_minor,method,note,actor,created_at,source,source_id').eq('source',source).eq('source_id',readId).order('created_at',{ascending:false}).limit(200),
        source==='event'?db.from('event_payments').select('id,kind,amount,method,note,paid_at,taken_by_name').eq('booking_id',readId).order('paid_at',{ascending:false}).limit(200):null,
        source==='order'?db.from('reservation_orders').select('id,title,client_id,service_date,status,total_minor,note,version').eq('id',readId).maybeSingle():null
      ]);
      if(record.error||activity.error||legacy?.error||order?.error)return failed();
      if(!record.data)return opsJson({error:'Запис не знайдено.'},404);
      const rows=[...(activity.data||[]),...(legacy?.data||[]).map(r=>({id:'event:'+r.id,source:'event',source_id:readId,kind:r.kind,amount_minor:Math.round(Number(r.amount)*100),method:r.method,note:r.note,actor:r.taken_by_name,created_at:r.paid_at}))];
      rows.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
      return opsJson({record:record.data,activity:rows,order:order?.data||null});
    }
    if(p.get('profiles')==='1') {
      const search=clean(p.get('q'),100).replace(/[\\%_*]/g,' ').trim();
      let query=db.from('reservation_clients').select('id,name,phone,email').order('name').limit(30);
      if(search)query=query.ilike('name','%'+search+'%');
      const r=await query;
      return r.error?failed():opsJson({profiles:r.data});
    }
    if(readId && p.get('client')==='1' && isId(readId)) {
      const r=await db.from('reservation_journal').select(recordFields).eq('client_id',readId).order('start_date',{ascending:false}).limit(100);
      return r.error?failed():opsJson({records:r.data});
    }
    const section=p.get('section')||'bookings';
    const search=clean(p.get('q'),100).replace(/[\\%_*]/g,' ').trim();
    const page=Number(p.get('page')||0);
    const origin=p.get('filter');
    if(!sections.some(s=>s===section)||!Number.isInteger(page)||page<0||page>10000)return bad();
    const from=page*journalPageSize,to=from+journalPageSize-1;
    if(section==='clients') {
      let query=db.from('reservation_contacts').select('id,source,source_id,name,phone,email,note,last_date,version',{count:'exact'}).order('name').order('id').range(from,to);
      if(search)query=query.ilike('search_text','%'+search+'%');
      if(origin==='profiles')query=query.eq('source','client');
      const r=await query;
      return r.error?failed():opsJson({rows:r.data,total:r.count});
    }
    if(section==='payments'||section==='comments') {
      let query=db.from('reservation_timeline').select('id,source,source_id,kind,note,method,actor,amount_minor,created_at',{count:'exact'}).order('created_at',{ascending:false}).order('id').range(from,to);
      query=section==='comments'?query.eq('kind','comment'):query.neq('kind','comment');
      if(search)query=query.ilike('search_text','%'+search+'%');
      if(isSource(origin))query=query.eq('source',origin);
      const r=await query;
      return r.error?failed():opsJson({rows:r.data,total:r.count});
    }
    const today=todayKyiv();
    const query=scheduleQuery(db,p,today,search,page);
    if(!query)return bad();
    const r=await query;
    return r.error?failed():opsJson({rows:r.data,total:r.count,today});
  } catch {return failed();}
}

export async function POST(req:Request) {
  const staff=await journalStaff(req);
  if(!staff)return opsJson({error:'Увійдіть у журнал.'},401);
  if(staff.role!=='superadmin')return opsJson({error:'Недостатньо прав.'},403);
  const b=await opsInput(req,12288);
  if(!b||!isId(b.requestId))return bad();
  const db=createAdminClient();
  const actor=staff.email;
  const note=clean(b.note,2000);
  try {
    if(b.action==='client') {
      const name=clean(b.name,160),phone=clean(b.phone,50),email=clean(b.email,254);
      if(name.length<2||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return bad();
      const values={name,phone,email,note,changed_by:actor,updated_at:new Date().toISOString()};
      if(isId(b.id)) {
        if(!Number.isInteger(b.version)||Number(b.version)<1)return bad();
        const r=await db.from('reservation_clients').update({...values,version:Number(b.version)+1}).eq('id',b.id).eq('version',b.version).select('id').maybeSingle();
        if(r.error)return failed();
        return r.data?opsJson({id:r.data.id}):opsJson({error:'Картку вже змінили. Оновіть журнал.'},409);
      }
      const r=await db.from('reservation_clients').upsert({id:b.requestId,...values},{onConflict:'id',ignoreDuplicates:true});
      return r.error?failed():opsJson({id:b.requestId});
    }
    if(b.action==='order') {
      const title=clean(b.title,160),total=b.amount===''?null:minorUnits(b.amount);
      if(title.length<2||!isId(b.client_id)||!isoDate(b.date)||!statuses.some(s=>s===b.status)||(b.amount!==''&&total===null))return bad();
      const values={title,client_id:b.client_id,service_date:b.date,status:b.status,total_minor:total,note,changed_by:actor,updated_at:new Date().toISOString()};
      if(isId(b.id)) {
        if(!Number.isInteger(b.version)||Number(b.version)<1)return bad();
        const prior=b.status==='cancelled'
          ?await db.from('reservation_orders').select('status').eq('id',b.id).eq('version',b.version).maybeSingle()
          :null;
        const r=await db.from('reservation_orders').update({...values,version:Number(b.version)+1}).eq('id',b.id).eq('version',b.version).select('id').maybeSingle();
        if(r.error)return failed();
        if(r.data&&(b.status==='confirmed'||prior?.data?.status==='confirmed')) {
          await notifyStaffActivity(b.status==='cancelled'?'Замовлення скасовано':'Замовлення оновлено',
            'journal','order:'+r.data.id+':'+(Number(b.version)+1),{day:b.date}).catch(()=>{});
        }
        return r.data?opsJson({id:r.data.id}):opsJson({error:'Замовлення вже змінили. Оновіть журнал.'},409);
      }
      const r=await db.from('reservation_orders').upsert({id:b.requestId,...values},{onConflict:'id',ignoreDuplicates:true})
        .select('id').maybeSingle();
      if(!r.error&&r.data&&b.status==='confirmed') {
        await notifyStaffActivity('Нове замовлення','journal','order:'+r.data.id+':1',{day:b.date}).catch(()=>{});
      }
      return r.error?failed():opsJson({id:b.requestId});
    }
    if(!isId(b.id)||!isSource(b.source))return bad();
    const exists=await db.from('reservation_journal').select('id').eq('source',b.source).eq('id',b.id).maybeSingle();
    if(exists.error)return failed();
    if(!exists.data)return opsJson({error:'Запис не знайдено.'},404);
    if(b.action==='link') {
      if(b.source==='order'||!isId(b.client_id))return bad();
      const r=await db.from('reservation_client_links').upsert({source:b.source,source_id:b.id,client_id:b.client_id,changed_by:actor},{onConflict:'source,source_id'});
      return r.error?failed():opsJson({id:b.id});
    }
    if(b.action!=='comment'&&b.action!=='deposit'&&b.action!=='refund')return bad();
    const isComment=b.action==='comment';
    const amount=isComment?null:minorUnits(b.amount);
    if(isComment?!note:!amount||typeof b.method!=='string'||!Object.prototype.hasOwnProperty.call(methodLabel,b.method))return bad();
    const r=await db.from('reservation_activity').upsert({id:b.requestId,source:b.source,source_id:b.id,kind:b.action,amount_minor:amount,method:isComment?null:b.method,note,actor},{onConflict:'id',ignoreDuplicates:true});
    return r.error?failed():opsJson({id:b.id});
  } catch {return failed();}
}
