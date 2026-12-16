import type { Calendar, Entry, Hotel, OpsRole } from '@/lib/ops/types';

export type BoardIdentity = { displayName:string; role:OpsRole };
export class BoardError extends Error {
  constructor(message:string, readonly status:number, readonly code?:string, readonly row?:number) {
    super(message);
  }
  get expired() {return this.status===401||this.status===403;}
}

type Options={
  actor?:BoardIdentity;
  body?:unknown;
  signal?:AbortSignal;
  timeout?:number;
  saving?:boolean;
};

// Bound the whole response including its body. Never replay a write on a
// timeout: the server may already have committed the original request ID.
export async function boardRequest<T>(url:string,{actor,body,signal,timeout=15000,saving=false}:Options={}):Promise<T> {
  const controller=new AbortController();
  const stop=()=>controller.abort();
  if(signal?.aborted)stop();
  signal?.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,timeout);
  try {
    const headers=new Headers();
    if(body!==undefined)headers.set('Content-Type','application/json');
    if(actor){
      headers.set('X-Ops-Editor',encodeURIComponent(actor.displayName));
      headers.set('X-Ops-Role',actor.role);
    }
    const response=await fetch(url,{
      method:body===undefined?'GET':'POST', headers, body:JSON.stringify(body),
      cache:'no-store',credentials:'same-origin',signal:controller.signal,
    });
    if(response.status===401)throw new BoardError('Сеанс завершився. Увійдіть повторно.',401);
    const json=await response.json().catch(()=>null);
    if(!response.ok&&saving&&response.status>=500&&!json?.error)throw new Error();
    if(!response.ok)throw new BoardError(
      typeof json?.error==='string'?json.error:'Сервер не зміг обробити запит. Спробуйте ще раз.',
      response.status,json?.code,json?.row,
    );
    if(!json||typeof json!=='object'||Array.isArray(json))throw new Error();
    return json as T;
  } catch(error) {
    if(error instanceof BoardError)throw error;
    if(saving)throw new BoardError('Не вдалося підтвердити збереження. Перевірте календар перед повторною спробою.',0,'UNKNOWN_SAVE');
    throw new BoardError(controller.signal.aborted?'Сервер довго не відповідає. Спробуйте ще раз.':'Немає відповіді від сервера. Перевірте з’єднання.',0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
  }
}

export function sameSession(expected:BoardIdentity,session?:BoardIdentity) {
  return session?.displayName===expected.displayName&&session.role===expected.role;
}

export async function readMonths(api:string,hotel:Hotel,months:string,actor:BoardIdentity,signal?:AbortSignal):Promise<Calendar&{session?:BoardIdentity}> {
  // Never render a partially loaded week as available or count a stay twice.
  const calendars=await Promise.all(months.split(',').map(async month=>{
    const calendar=await boardRequest<Calendar&{session?:BoardIdentity}>(`${api}?hotel=${hotel}&month=${month}`,{actor,signal});
    if(calendar.session&&!sameSession(actor,calendar.session))throw new BoardError('Обліковий запис змінився.',401);
    if(!Array.isArray(calendar.rooms)||!Array.isArray(calendar.entries))throw new BoardError('Не вдалося прочитати календар.',0);
    return calendar;
  }));
  if(calendars.length===1)return calendars[0];
  const entries=new Map<string,Entry>();
  for(const calendar of calendars)for(const e of calendar.entries)entries.set(`${e.origin||'internal'}:${e.id}`,e);
  return {...calendars[0],entries:Array.from(entries.values())};
}

// Preserve complete user turns: cutting through a date or surname can change
// the meaning of a follow-up. Never put model instructions into this history.
export function nextHistory(history:string[],question:string) {
  if(!question||question.length>3000)return [];
  const turns=[...history.slice(-3),question];
  while(turns.join('').length>3000)turns.shift();
  return turns;
}
