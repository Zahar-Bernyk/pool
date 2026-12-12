export const journalHost='reservations.pidgoretskyymaietok.com';
export const sections=['bookings','clients','orders','payments','comments'] as const;
export type Section=typeof sections[number];
export const sectionLabel:Record<Section,string>={bookings:'Бронювання',clients:'Клієнти',orders:'Замовлення',payments:'Завдатки',comments:'Коментарі'};
export const sources=['internal','online','event','pool','order'] as const;
export type Source=typeof sources[number];
export const sourceLabel:Record<Source,string>={internal:'Шахматка',online:'Готель онлайн',event:'Події',pool:'Басейн',order:'Замовлення'};
export const statuses=['tentative','confirmed','completed','cancelled'] as const;
export const statusLabel:Record<string,string>={active:'Активне',tentative:'Попередньо',confirmed:'Підтверджено',completed:'Завершено',cancelled:'Скасовано',used:'Використано'};
export const methodLabel:Record<string,string>={cash:'Готівка',card:'Картка',transfer:'Переказ',other:'Інше'};
export type RecordRow={source:Source;id:string;category:string;hotel:'manor'|'opal'|null;title:string;code:string|null;start_date:string;end_date:string|null;status:string;client_name:string|null;phone:string|null;email:string|null;note:string|null;total_minor:number|null;online_paid_minor:number|null;client_id:string|null};
export type ClientRow={id:string;source:Source|'client';source_id:string;name:string;phone:string|null;email:string|null;note:string|null;last_date:string|null;version:number|null};
export type Activity={id:string;created_at:string;actor:string|null;kind:string;amount_minor:number|null;method:string|null;note:string|null;source:Source;source_id:string};
export type Order={id:string;title:string;client_id:string;service_date:string;status:string;total_minor:number|null;note:string;version:number};
export const journalPageSize=35;
export function money(minor:number) {return new Intl.NumberFormat('uk-UA',{style:'currency',currency:'UAH'}).format(minor/100);}
export function minorUnits(raw:unknown):number|null {
  if(typeof raw!=='string'||!/^\d{1,9}(?:[.,]\d{1,2})?$/.test(raw.trim()))return null;
  const [a,b='']=raw.trim().split(/[.,]/);const n=Number(a)*100+Number(b.padEnd(2,'0'));return n<=10000000000?n:null;
}
