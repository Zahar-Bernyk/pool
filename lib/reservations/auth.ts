import 'server-only';
import { createHmac } from 'node:crypto';
import { cookies,headers } from 'next/headers';
import { createAdminClient } from '@/lib/supabase/admin';
import { getStaff,type Staff } from '@/lib/events/auth';
import { isAdminEmail } from '@/lib/supabase/admin-access';
import { journalHost } from './types';

export const mobileCookie='__Host-pmaietok-staff';
export const journalHostAllowed=()=>process.env.VERCEL_ENV!=='production'||headers().get('host')?.toLowerCase()===journalHost;

const deskPaths=new Set(['','/overview','/events','/ai','/calendar','/calendar/ai',
  '/calendar/batch','/calendar/plan','/voice-note'].map(suffix=>'/api/reservations'+suffix));

export async function journalStaff(req?:Request):Promise<Staff|null> {
  const host=headers().get('host')?.toLowerCase();
  if(host==='pidgoretskyymaietok.com'||host==='www.pidgoretskyymaietok.com') {
    // /admin has a Supabase browser session. Keep PIN, app bearer and private
    // WKWebView cookies out of this path. Verify both permissions on every call.
    if(!req || !deskPaths.has(new URL(req.url).pathname) ||
      req.headers.has('authorization') || req.headers.get('host')?.toLowerCase()!==host ||
      (req.method!=='GET' && req.method!=='POST'))return null;
    const origin=req.headers.get('origin'), source=req.headers.get('sec-fetch-site');
    if((source && source!=='same-origin') || ((req.method==='POST'||origin!==null) && origin!=='https://'+host))return null;
    const staff=await getStaff();
    return staff&&isAdminEmail(staff.email)?staff:null;
  }
  if(!journalHostAllowed())return null;
  const token=cookies().get(mobileCookie)?.value;
  if(req?.headers.has('authorization'))return getStaff(req,true);
  if(!token)return getStaff(req);
  // The app installs a host-only cookie in its private in-app browser. Validate
  // its Supabase token and the current staff role on every request.
  return getStaff(new Request('https://'+journalHost,{headers:{Authorization:'Bearer '+token}}),true);
}
export async function authenticateJournalCredentials(email:string,password:string) {
  const response=await fetch(process.env.NEXT_PUBLIC_SUPABASE_URL+'/auth/v1/token?grant_type=password',{
    method:'POST',cache:'no-store',signal:AbortSignal.timeout(12000),
    headers:{apikey:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,'Content-Type':'application/json'},
    body:JSON.stringify({email,password})
  });
  if(!response.ok)return null;
  const session=await response.json();
  if(typeof session.access_token!=='string'||typeof session.expires_in!=='number')return null;
  const {data}=await createAdminClient().from('staff_roles').select('role,active')
    .eq('email',String(session.user?.email||'').toLowerCase()).maybeSingle();
  return data?.active!==false&&(data?.role==='admin'||data?.role==='superadmin')?session as {access_token:string;expires_in:number}:null;
}
export function journalActor(email:string) {
  const hex=createHmac('sha256',process.env.SUPABASE_SERVICE_ROLE_KEY!).update('journal:'+email).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}
