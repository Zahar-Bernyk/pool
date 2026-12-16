'use client';

import { useEffect,useRef,useState } from 'react';
import type { PlanLine } from '@/lib/ops/batch';
import { actionLabel,addDays,hotelNames,normalizeChange,roomLabel,sharingLabel,type Calendar,type Change,type Entry,type Hotel,type Sharing } from '@/lib/ops/types';
import { boardRequest, BoardError, type BoardIdentity } from './ops-requests';
import css from './ops.module.css';

export type BulkDraft={lines:PlanLine[];issues:string[]};
const lineFrom=(e:Entry):PlanLine=>({change:{action:'edit',id:e.id,version:e.version,room:e.room,check_in:e.check_in,check_out:e.check_out,guests:e.guests,sharing:e.sharing,note:e.note},
  before:{room:e.room,checkIn:e.check_in,checkOut:e.check_out,guests:e.guests}});
export async function bookingPhoto(file:File) {
  if(!file.type.startsWith('image/')||file.size>30_000_000)throw new Error('Виберіть зображення розміром до 30 МБ.');
  const image=new Image(),url=URL.createObjectURL(file);
  try {
    image.src=url;await image.decode();
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('Не вдалося підготувати зображення.');
    for(const [size,q] of [[2000,.84],[1600,.74],[1280,.67]]){
      const scale=Math.min(1,size/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const result=canvas.toDataURL('image/jpeg',q);
      if(result.length<=1_490_000&&result.startsWith('data:image/jpeg;base64,'))return result;
    }
    throw new Error('Зображення надто велике. Обріжте його до списку бронювань.');
  }finally {URL.revokeObjectURL(url);}
}

export default function OpsBatch({draft,hotel,day,data,api,onClose,onSaved,actor,onExpired}:{actor?:BoardIdentity;onExpired?:()=>void;draft:BulkDraft;hotel:Hotel;day:string;data:Calendar;api:string;onClose:()=>void;onSaved:(count:number)=>void}) {
  const [lines,setLines]=useState(draft.lines),[picked,setPicked]=useState('');
  const [accepted,setAccepted]=useState(false),[phase,setPhase]=useState<'check'|'checked'|'save'|'idle'>('idle');
  const [message,setMessage]=useState(''),[error,setError]=useState(false),[badRow,setBadRow]=useState(0);
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
  const ref=useRef<HTMLDialogElement>(null);
  const busy=phase==='check'||phase==='save';
  useEffect(()=>{ref.current?.showModal();},[]);
  const updated=(v:PlanLine[])=>{setLines(v);setPhase('idle');setMessage('');setBadRow(0);setRequestId(crypto.randomUUID());};
  const patch=(i:number,v:Partial<Change>)=>updated(lines.map((l,j)=>j===i?{...l,change:{...l.change,...v}}:l));
  const title=(room?:number)=>{const r=data.rooms.find(r=>r.number===room);return r?roomLabel(r):room?`№${room}`:'Номер не вибрано';};
  const available=data.entries.filter(e=>!e.origin&&e.kind==='booking'&&!lines.some(l=>l.change.id===e.id));
  const addNew=()=>updated([...lines,{change:{action:'book',room:undefined,check_in:day,check_out:addDays(day,1),guests:[],sharing:'private',note:''}}]);
  const addExisting=()=>{const entry=available.find(e=>e.id===picked);if(entry){updated([...lines,lineFrom(entry)]);setPicked('');}};

  async function submit(preview:boolean) {
    if(busy||(!accepted&&draft.issues.length)||!lines.length||(!preview&&phase!=='checked'))return;
    const changes=lines.map(l=>normalizeChange({...l.change,guests:l.change.guests?.map(s=>s.trim()).filter(Boolean)}));
    const invalid=changes.findIndex(c=>!c);
    if(invalid>=0){setBadRow(invalid+1);setError(true);setMessage(`Рядок ${invalid+1}. Заповніть номер, дати та гостей.`);return;}
    setPhase(preview?'check':'save');setMessage('');setError(false);setBadRow(0);
    try{
      const json=await boardRequest<{changed:number}>(`${api}/batch`,{actor,saving:!preview,timeout:25000,body:{hotel,requestId,preview,changes}});
      if(preview){setPhase('checked');setMessage('Конфліктів немає. Нічого ще не збережено.');}
      else onSaved(json.changed);
    }catch(e){
      setPhase('idle');
      if(e instanceof BoardError&&e.expired&&onExpired){
        onExpired();setMessage('Перевірте план ще раз після входу.');return;
      }
      const row=e instanceof BoardError&&typeof e.row==='number'?e.row:0;
      setError(true);setBadRow(row);
      setMessage((row?`Рядок ${row}. `:'')+(e instanceof Error?e.message:'Не вдалося виконати запит.'));
    }
  }

  return <dialog ref={ref} className={`${css.dialog} ${css.bulkDialog}`} aria-labelledby="bulk-title" onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
    <div className={css.dialogBody}>
      <div className={css.aiHeader}><div><p className={css.eyebrow}>{hotelNames[hotel]}</p><h2 id="bulk-title">Групове бронювання і переселення</h2></div><button onClick={onClose} disabled={busy} className={css.iconButton} aria-label="Закрити">×</button></div>
      <p className={css.muted}>Додайте бронювання до плану або виберіть наявні записи цього місяця. Перевіримо всі зміни разом, навіть коли гості міняються номерами.</p>
      {!!draft.issues.length&&<div className={css.info}>
        <strong>Потрібно уточнити</strong><ul>{draft.issues.map((s,i)=><li key={i}>{s}</li>)}</ul>
        <label className={css.checkbox}><input type="checkbox" checked={accepted} disabled={busy} onChange={e=>{setAccepted(e.target.checked);setPhase('idle');setMessage('');}}/> Продовжити лише з рядками нижче</label>
      </div>}
      <div className={css.bulkTools}>
        <button className={css.secondary} disabled={busy||lines.length>=30} onClick={addNew}>+ Новий запис</button>
        <select aria-label="Наявне бронювання" value={picked} disabled={busy||lines.length>=30} onChange={e=>setPicked(e.target.value)}>
          <option value="">Оберіть наявний запис</option>
          {available.map(e=><option key={e.id} value={e.id}>{title(e.room)} · {e.guests.join(' + ')} · {e.check_in} → {e.check_out}</option>)}
        </select>
        <button className={css.secondary} disabled={busy||lines.length>=30||!picked} onClick={addExisting}>Додати до плану</button>
      </div>
      {lines.map(({change:c,before},i)=><fieldset className={`${css.bulkLine} ${css.form}`} key={c.id||i} disabled={busy} aria-invalid={badRow===i+1}>
        <legend>{i+1}. {actionLabel[c.action]}</legend>
        {before&&<p className={css.muted}>Було · {title(before.room)} · {before.checkIn} → {before.checkOut} · {before.guests.join(' + ')}</p>}
        {c.action!=='cancel'&&<>
          <div className={css.bulkFields}>
            <label>Номер<select value={c.room||''} onChange={e=>patch(i,{room:Number(e.target.value)||undefined})}>
              <option value="">Оберіть номер</option>
              {data.rooms.map(r=><option key={r.number} value={r.number}>{roomLabel(r)} · до {r.capacity}</option>)}
            </select></label>
            <label>Заїзд<input type="date" value={c.check_in||''} onChange={e=>patch(i,{check_in:e.target.value})}/></label>
            <label>Виїзд<input type="date" value={c.check_out||''} onChange={e=>patch(i,{check_out:e.target.value})}/></label>
          </div>
          <div className={css.fields}>
            <label>Гості, по одному на рядок<textarea rows={2} value={(c.guests||[]).join('\n')} onChange={e=>patch(i,{guests:e.target.value.split('\n')})}/></label>
            <label>Підселення<select value={c.sharing||'private'} onChange={e=>patch(i,{sharing:e.target.value as Sharing})}>{Object.entries(sharingLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          </div>
        </>}
        <div className={css.actions}>
          {c.id&&c.action==='edit'&&<button type="button" className={css.ghost} onClick={()=>patch(i,{action:'cancel'})}>Позначити скасування</button>}
          {c.action==='cancel'&&<button type="button" className={css.ghost} onClick={()=>patch(i,{action:'edit',room:c.room??before?.room,check_in:c.check_in??before?.checkIn,check_out:c.check_out??before?.checkOut,guests:c.guests??before?.guests})} disabled={!c.room}>Залишити бронювання</button>}
          <button type="button" className={css.ghost} onClick={()=>updated(lines.filter((_,j)=>j!==i))}>Прибрати з плану</button>
        </div>
        {badRow===i+1&&message&&<p className={css.error}>{message}</p>}
      </fieldset>)}
      {message&&<p className={error?css.error:css.ok} role={error?'alert':'status'}>{message}</p>}
      <div className={css.actions}>
        <button className={css.secondary} onClick={()=>submit(true)} disabled={busy||!lines.length||(!accepted&&!!draft.issues.length)}>{phase==='check'?'Перевіряю…':'Перевірити весь план'}</button>
        <button className={css.primary} onClick={()=>submit(false)} disabled={phase!=='checked'}>{phase==='save'?'Зберігаю…':`Зберегти зміни (${lines.length})`}</button>
      </div>
    </div>
  </dialog>;
}
