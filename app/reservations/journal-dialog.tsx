'use client';
import {createContext,useContext,useEffect,useRef} from 'react';
import css from './journal.module.css';

export const DialogActivity=createContext(true);

export function Dialog({title,onClose,children}:{title:string;onClose:()=>void;children:React.ReactNode}) {
  const active=useContext(DialogActivity);
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current;if(active&&d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[active]);
  return <dialog ref={ref} className={css.dialog} onCancel={e=>{e.preventDefault();onClose();}} aria-label={title}>
    <header className={css.modalHead}><h2>{title}</h2><button className={css.ghost} onClick={onClose} aria-label='Закрити'>×</button></header>
    {children}
  </dialog>;
}
