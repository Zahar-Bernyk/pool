import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { cookies, headers } from 'next/headers';
import { uuidPattern, type OpsRole } from './types';

export const opsHost='ops-forclients.pidgoretskyymaietok.com';
export const pinCookie=process.env.NODE_ENV==='production'?'__Host-ops-staff':'ops-staff';
export const pinLifetime=8*60*60;
export const pinCookieOptions={httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict' as const,path:'/'};

function configuration() {
  const viewer=process.env.OPS_ACCESS_PIN;
  const editorValue=process.env.OPS_EDITOR_PIN;
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!viewer||!/^\d{4,12}$/.test(viewer)||!key||key.length<32) return null;
  const editor=editorValue&&/^\d{4,12}$/.test(editorValue)&&editorValue!==viewer?editorValue:null;
  return {viewer,editor,identityKey:key,key:sign(key,`hotel-ops:pin:v3:${viewer}:${editor??'-'}`)};
}

export const opsPinConfigured=()=>configuration()!==null;
export function opsHostAllowed(host=headers().get('host')) {
  return process.env.VERCEL_ENV!=='production' || host?.toLowerCase()===opsHost;
}

function sign(key:Buffer|string, value:string) {return createHmac('sha256',key).update(value).digest();}
function scopedUuid(key:Buffer|string, purpose:string, value:string) {
  const bytes=sign(key,`hotel-ops:v2:${purpose}:${value}`).subarray(0,16);
  bytes[6]=(bytes[6]&0x0f)|0x80;
  bytes[8]=(bytes[8]&0x3f)|0x80;
  const s=bytes.toString('hex');
  return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;
}

function cleanName(value:unknown) {
  if(typeof value!=='string'||value.length>96) return null;
  const clean=value.normalize('NFKC').trim().replace(/\s+/gu,' ').replace(/[ʼ’‘]/gu,"'").replace(/[‐‑]/gu,'-');
  return clean.length<=60 && /^\p{L}[\p{L}\p{M}]*(?:[ '\-]\p{L}[\p{L}\p{M}]*)*$/u.test(clean)?clean:null;
}

export function opsDisplayName(first:unknown,last:unknown) {
  const firstName=cleanName(first),lastName=cleanName(last);
  return firstName&&lastName?`${firstName} ${lastName}`:null;
}

export function opsActorId(name:string) {
  const c=configuration();
  if(!c) throw new Error('OPS_PIN_UNCONFIGURED');
  return scopedUuid(c.identityKey,'actor',name.toLocaleLowerCase('uk'));
}

export function opsAttemptKeys(req:Request) {
  const c=configuration();
  if(!c) return null;
  const vercel=req.headers.get('x-vercel-forwarded-for');
  const ip=(vercel||req.headers.get('x-forwarded-for'))?.trim();
  if(process.env.VERCEL_ENV==='production'&&(!ip||!isIP(ip))) return null;
  return {
    client:scopedUuid(c.identityKey,'client',ip&&isIP(ip)?ip.toLowerCase():'local'),
    global:scopedUuid(c.key,'shared-budget','login'),
  };
}

export function matchOpsPin(attempt:unknown):OpsRole|null {
  const c=configuration();
  if(!c||typeof attempt!=='string'||!/^\d{4,12}$/.test(attempt)) return null;
  const candidate=sign(c.key,`check:${attempt}`);
  const isViewer=timingSafeEqual(candidate,sign(c.key,`check:${c.viewer}`));
  const isEditor=timingSafeEqual(candidate,sign(c.key,`check:${c.editor??'-'}`));
  return isViewer?'viewer':isEditor&&c.editor?'editor':null;
}

export function issueOpsPin(session:string, now=Math.floor(Date.now()/1000)) {
  const c=configuration();
  if(!c||!uuidPattern.test(session)) throw new Error('OPS_SESSION_INVALID');
  const expires=now+pinLifetime;
  const signed=`${session}.${expires}`;
  return `${signed}.${sign(c.key,`session:${signed}`).toString('base64url')}`;
}

export function verifyOpsPin(token:string|undefined,now=Math.floor(Date.now()/1000)) {
  const c=configuration();
  if(!c||!token||token.length>95) return null;
  const [session,exp,mac,extra]=token.split('.');
  if(extra!==undefined||!uuidPattern.test(session)||!/^\d{9,11}$/.test(exp)||!mac||!/^[-_A-Za-z0-9]{43}$/.test(mac)) return null;
  const expires=Number(exp);
  if(expires<=now||expires>now+pinLifetime) return null;
  const digest=Buffer.from(mac,'base64url');
  return digest.length===32&&timingSafeEqual(digest,sign(c.key,`session:${session}.${expires}`))?session:null;
}

export function getOpsSession() {
  return verifyOpsPin(cookies().get(pinCookie)?.value);
}
