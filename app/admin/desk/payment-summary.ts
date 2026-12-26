import {addDays,isoDate} from '@/lib/ops/types';

export const periods={day:'Сьогодні',week:'7 днів',month:'Місяць',year:'Рік',all:'Увесь час'} as const;
export type Period=keyof typeof periods;
type Department='hotel'|'pool';
type Amount={amount:number;count:number};
type Entry=Amount & {date:string};
export type Summary={today:string;hotel:Entry[];pool:Entry[]};
type Row={date:string;hotel:Amount;pool:Amount};
const row=(date:string):Row=>({date,hotel:{amount:0,count:0},pool:{amount:0,count:0}});

// Fail closed on partial data or an old server which only acknowledges the password.
export function parseSummary(value:unknown):Summary {
  const data=value as Partial<Summary>&{ok?:boolean};
  if(data?.ok!==true||!isoDate(data.today))throw Error('Missing report');
  function department(items?:Entry[]):Entry[] {
    if(!Array.isArray(items))throw Error('Missing department');
    return items.map(({date,amount,count})=>{
      if(!isoDate(date)||!Number.isFinite(amount)||!Number.isSafeInteger(count)||count<0)throw Error('Invalid entry');
      return {date,amount,count};
    });
  }
  return {today:data.today,hotel:department(data.hotel),pool:department(data.pool)};
}

export function summarize(data:Summary,period:Period) {
  const {today}=data;
  const start=addDays(today,-6);
  const prefix=today.slice(0,period==='month'?7:period==='year'?4:period==='day'?10:0);
  const total=row('');
  const rows=new Map<string,Row>();
  function add(key:Department) {
    for(const {date,amount,count} of data[key]){
      if(period==='week'?(date<start||date>today):!date.startsWith(prefix))continue;
      const group=date.slice(0,period==='all'?4:period==='year'?7:10);
      const entry=rows.get(group)??row(group);
      for(const target of [total,entry]){
        target[key].amount+=amount;
        target[key].count+=count;
      }
      rows.set(group,entry);
    }
  }
  add('hotel');
  add('pool');
  return {total,rows:[...rows.values()].sort((a,b)=>b.date.localeCompare(a.date))};
}
