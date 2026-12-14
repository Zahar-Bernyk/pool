import type {Metadata} from 'next';
import {notFound} from 'next/navigation';
import {journalHostAllowed,journalStaff} from '@/lib/reservations/auth';
import {WebDesk} from '@/app/admin/desk/WebDesk';
import {OpsBoard} from '@/app/ops-forclients/ops-board';
import {Journal,JournalLogin} from './journal';
import styles from './journal.module.css';
import { isoDate,isHotel } from '@/lib/ops/types';

export const dynamic='force-dynamic';
export const metadata:Metadata={title:'Електронний журнал | Підгорецький Маєток',robots:{index:false,follow:false}};
export default async function Page({searchParams}:{searchParams:{view?:string;app?:string;hotel?:string;day?:string}}) {
  if(!journalHostAllowed())notFound();
  const staff=await journalStaff();
  if(!staff)return <JournalLogin/>;
  const name=staff.fullName||staff.email;
  const canEdit=staff.role==='superadmin';
  const embedded=searchParams.app==='1';
  if(!embedded)return <WebDesk site="reservations" email={staff.email} name={name} role={staff.role}
    initialView={searchParams.view} initialHotel={isHotel(searchParams.hotel)?searchParams.hotel:undefined}
    initialDay={isoDate(searchParams.day)?searchParams.day:undefined} aiEnabled={Boolean(process.env.OPENAI_API_KEY)}/>;
  if(searchParams.view==='calendar')return <OpsBoard displayName={name} canEdit={canEdit} journalMode embedded={embedded}
    initialHotel={isHotel(searchParams.hotel)?searchParams.hotel:undefined}
    initialDay={isoDate(searchParams.day)?searchParams.day:undefined}/>;
  if(!canEdit)return <main className={styles.center}><section className={styles.login}>
    <p className={styles.eyebrow}>Робочий простір</p><h1>Електронний журнал</h1>
    <p>Картки клієнтів, коментарі й суми оплат доступні супер­адміністратору.</p>
    <a className={styles.primary} href={embedded?'/reservations?view=calendar&app=1':'/reservations?view=calendar'}>Відкрити шахматку</a>
    {!embedded&&<JournalLogin logoutOnly/>}
  </section></main>;
  return <Journal name={name} aiEnabled={Boolean(process.env.OPENAI_API_KEY)} embedded={embedded}/>;
}
