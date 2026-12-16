import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getOpsUser } from '@/lib/ops/server';
import { opsHostAllowed, opsPinConfigured } from '@/lib/ops/pin';
import { bookingBoardTitle } from '@/lib/ops/types';
import { OpsBoard, OpsLogin } from './ops-board';
import css from './ops.module.css';

export const dynamic='force-dynamic';
export const metadata:Metadata={title:`${bookingBoardTitle} | Підгорецький Маєток`,robots:{index:false,follow:false}};

export default async function Page() {
  if(!opsHostAllowed()) notFound();
  const configured=opsPinConfigured();
  const user=configured?await getOpsUser():null;
  if(user===undefined)return <main className={`${css.shell} ${css.login}`}>
    <section className={css.loginCard}>
      <h1>{bookingBoardTitle}</h1>
      <p role="alert">Тимчасово не вдалося перевірити сеанс.</p>
      <form><button className={css.primary} type="submit">Спробувати ще раз</button></form>
    </section>
  </main>;
  return user?<OpsBoard displayName={user.displayName} canEdit={user.role==='editor'}/>:<OpsLogin configured={configured}/>;
}
