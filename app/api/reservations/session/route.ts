import { opsInput,opsJson } from '@/lib/ops/server';
import { authenticateJournalCredentials,journalHostAllowed,mobileCookie } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { createHmac } from 'node:crypto';

export const dynamic='force-dynamic';
export async function POST(req:Request) {
  if(!journalHostAllowed())return opsJson({error:'Недоступно.'},404);
  const body=await opsInput(req,8192);
  if(body?.action==='logout') {
    const res=opsJson({ok:true});
    res.cookies.set(mobileCookie,'',{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:0});
    return res;
  }
  if(typeof body?.email!=='string'||typeof body.password!=='string'||!body.email.trim()||body.email.length>254||!body.password||body.password.length>512)
    return opsJson({error:'Введіть пошту й пароль.'},400);
  try {
    // Reuse the database limiter; use a different namespace from calendar AI.
    const key=process.env.SUPABASE_SERVICE_ROLE_KEY!;
    const ip=req.headers.get('x-vercel-forwarded-for')||'local';
    const hash=createHmac('sha256',key).update('journal_login:'+ip).digest('hex');
    const actor=`${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
    const quota=await createAdminClient().rpc('ops_take_ai_slot',{p_actor:actor});
    if(quota.error)return opsJson({error:'Вхід тимчасово недоступний.'},503);
    if(!quota.data)return opsJson({error:'Забагато спроб. Спробуйте за хвилину.'},429);
    const email=body.email.trim().toLowerCase();
    const session=await authenticateJournalCredentials(email.includes('@')?email:email+'@pidgoretskyymaietok.com',body.password);
    if(!session)return opsJson({error:'Перевірте пошту, пароль і доступ співробітника.'},401);
    const res=opsJson({ok:true});
    res.cookies.set(mobileCookie,session.access_token,{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:Math.min(session.expires_in,3600)});
    return res;
  } catch {return opsJson({error:'Вхід тимчасово недоступний.'},503);}
}
