import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies, headers } from 'next/headers';

export const opsHost='ops-forclients.pidgoretskyymaietok.com';
export const pinCookie=process.env.NODE_ENV==='production'?'__Host-ops-pin':'ops-pin';
export const pinLifetime=8*60*60;
export const pinCookieOptions={httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict' as const,path:'/'};

function configuration() {
  const pin=process.env.OPS_ACCESS_PIN;
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!pin||!/^\d{4,12}$/.test(pin)||!key||key.length<32) return null;
  return {pin,key:createHmac('sha256',key).update(`hotel-ops:pin:v1:${pin}`).digest()};
}

export const opsPinConfigured=()=>configuration()!==null;
export function opsHostAllowed(host=headers().get('host')) {
  return process.env.VERCEL_ENV!=='production' || host?.toLowerCase()===opsHost;
}

function sign(key:Buffer, value:string) {return createHmac('sha256',key).update(value).digest();}

export function matchOpsPin(attempt:unknown) {
  const c=configuration();
  if(!c||typeof attempt!=='string'||!/^\d{4,12}$/.test(attempt)) return false;
  return timingSafeEqual(sign(c.key,`check:${attempt}`),sign(c.key,`check:${c.pin}`));
}

export function issueOpsPin(user:string, now=Math.floor(Date.now()/1000)) {
  const c=configuration();
  if(!c) throw new Error('OPS_PIN_UNCONFIGURED');
  const expires=now+pinLifetime;
  return `${expires}.${sign(c.key,`session:${user}:${expires}`).toString('base64url')}`;
}

export function verifyOpsPin(token:string|undefined,user:string,now=Math.floor(Date.now()/1000)) {
  const c=configuration();
  if(!c||!token||!/^\d{9,11}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [exp,mac]=token.split('.');
  const expires=Number(exp);
  if(expires<=now||expires>now+pinLifetime) return false;
  const digest=Buffer.from(mac,'base64url');
  return digest.length===32&&timingSafeEqual(digest,sign(c.key,`session:${user}:${expires}`));
}

export function hasOpsPin(user:string) {
  return verifyOpsPin(cookies().get(pinCookie)?.value,user);
}
