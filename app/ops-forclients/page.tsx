import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getOpsUser } from '@/lib/ops/server';
import { opsHostAllowed, opsPinConfigured } from '@/lib/ops/pin';
import { bookingBoardTitle } from '@/lib/ops/types';
import { OpsBoard, OpsLogin } from './ops-board';

export const dynamic='force-dynamic';
export const metadata:Metadata={title:`${bookingBoardTitle} | Підгорецький Маєток`,robots:{index:false,follow:false}};

export default async function Page() {
  if(!opsHostAllowed()) notFound();
  const configured=opsPinConfigured();
  const user=configured?await getOpsUser():null;
  return user?<OpsBoard displayName={user.displayName} canEdit={user.role==='editor'}/>:<OpsLogin configured={configured}/>;
}
