'use client';

import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {addDays} from '@/lib/ops/types';
import {parseSummary,periods,summarize,type Period,type Summary} from './payment-summary';
import {Icon} from './Icon';
import css from './payment-report.module.css';

const uah=new Intl.NumberFormat('uk-UA',{style:'currency',currency:'UAH',minimumFractionDigits:0,maximumFractionDigits:2});
const fullDate=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Kyiv'});
const monthYear=new Intl.DateTimeFormat('uk-UA',{month:'long',year:'numeric',timeZone:'Europe/Kyiv'});
const date=(key:string)=>new Date(key+'T12:00:00Z');
const label=(key:string)=>key.length===4?key:key.length===7?monthYear.format(date(key+'-01')):fullDate.format(date(key));

function range(today:string,period:Period){
  switch(period){
    case 'day':return label(today);
    case 'week':return label(addDays(today,-6))+' – '+label(today);
    case 'month':return label(today.slice(0,7));
    case 'year':return today.slice(0,4);
    case 'all':return 'Увесь час';
  }
}

function Lock(){
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <rect x="4" y="10" width="16" height="11" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v1"/>
  </svg>;
}

export default function PaymentReport(){
  const [summary,setSummary]=useState<Summary|null>(null);
  const [password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null);
  const lock=useCallback(()=>{
    request.current?.abort();
    request.current=null;
    setSummary(null);setPassword('');setError('');setBusy(false);
  },[]);
  useEffect(()=>{
    const hide=()=>{if(document.hidden)lock();};
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',lock);
    return ()=>{
      request.current?.abort();request.current=null;
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',lock);
    };
  },[lock]);

  async function unlock(){
    if(!password||request.current)return;
    const controller=new AbortController();
    request.current=controller;
    const timer=setTimeout(()=>controller.abort(),30000);
    setBusy(true);setError('');setPassword('');
    try{
      const res=await fetch('/api/reports/unlock',{method:'POST',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({password,summary:true})});
      if(request.current!==controller)return;
      if(!res.ok){
        setError(res.status===429?'Забагато спроб. Зачекайте хвилину.':res.status===403?'Неправильний пароль.':
          res.status===401?'Увійдіть у панель повторно.':'Не вдалося отримати звіт. Спробуйте пізніше.');
        return;
      }
      const result=parseSummary(await res.json());
      if(request.current===controller&&!controller.signal.aborted&&!document.hidden)setSummary(result);
    } catch {
      if(request.current===controller)setError('Не вдалося завантажити звіт. Спробуйте ще раз.');
    } finally {
      clearTimeout(timer);
      if(request.current===controller){request.current=null;setBusy(false);}
    }
  }
  return <main className={css.report}>
    {summary?<Details data={summary} onLock={lock}/>:<form className={css.gate} onSubmit={e=>{e.preventDefault();void unlock();}}>
      <span><Lock/></span>
      <h2>Оплати готелю й басейну</h2>
      <label htmlFor="report-password">Введіть окремий пароль до звіту</label>
      <input id="report-password" type="password" autoComplete="off" placeholder="Пароль" maxLength={128}
        value={password} onChange={e=>{setPassword(e.target.value);setError('');}} readOnly={busy} aria-invalid={!!error}/>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" disabled={busy||!password}>{busy?'Завантажуємо…':'Відкрити звіт'}</button>
    </form>}
  </main>;
}

function Details({data,onLock}:{data:Summary;onLock:()=>void}){
  const [period,setPeriod]=useState<Period>('month');
  const {total,rows}=useMemo(()=>summarize(data,period),[data,period]);
  const overall=total.hotel.amount+total.pool.amount;
  const count=total.hotel.count+total.pool.count;
  return <>
    <div className={css.toolbar}>
      <div className={css.tabs} role="group" aria-label="Період звіту">
        {(Object.keys(periods) as Period[]).map(p=>
          <button key={p} type="button" aria-pressed={period===p} onClick={()=>setPeriod(p)}>{periods[p]}</button>)}
      </div>
      <button type="button" className={css.lock} onClick={onLock}><Lock/>Заблокувати</button>
    </div>
    <div className={css.cards} aria-live="polite" aria-atomic="true">
      <section className={css.hero}>
        <h2>Оплачено разом</h2>
        <strong>{uah.format(overall)}</strong>
        <span>{range(data.today,period)}</span>
      </section>
      {(['hotel','pool'] as const).map(key=><section key={key}>
        <h2><Icon name={key}/>{key==='hotel'?'Готель':'Басейн'}</h2>
        <strong>{uah.format(total[key].amount)}</strong>
        <span>Бронювань · {total[key].count}</span>
      </section>)}
    </div>
    <p className={css.note}>Лише оплачені активні бронювання. Готель за датою заїзду, басейн за датою відвідування.</p>
    <section className={css.breakdown}>
      <h2>{period==='year'?'За місяцями':period==='all'?'За роками':'За днями'}
        <span>Бронювань · {count}</span>
      </h2>
      {!rows.length?<p>За цей період немає оплачених бронювань.</p>:
      <table aria-label="Розподіл оплат">
        <thead><tr><th scope="col">Період</th><th scope="col">Готель</th><th scope="col">Басейн</th><th scope="col">Разом</th></tr></thead>
        <tbody>{rows.map(r=><tr key={r.date}>
          <th scope="row">{label(r.date)}</th>
          <td><span aria-hidden="true">Готель</span>{uah.format(r.hotel.amount)}</td>
          <td><span aria-hidden="true">Басейн</span>{uah.format(r.pool.amount)}</td>
          <td><span aria-hidden="true">Разом</span>{uah.format(r.hotel.amount+r.pool.amount)}</td>
        </tr>)}</tbody>
      </table>}
    </section>
  </>;
}
