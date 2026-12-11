import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getOpsStaff } from '@/lib/ops/server';
import { hasOpsPin, opsHostAllowed, opsPinConfigured } from '@/lib/ops/pin';
import { OpsBoard, OpsLogin } from './ops-board';

export const dynamic='force-dynamic';
export const metadata:Metadata={title:'Шахматка готелів | Підгорецький Маєток',robots:{index:false,follow:false}};

export default async function Page() {
  if(!opsHostAllowed()) notFound();
  const configured=opsPinConfigured();
  const user=configured?await getOpsStaff():null;
  return user&&hasOpsPin(user.id)?<OpsBoard email={user.email||''}/>:<OpsLogin configured={configured} staffSignedIn={Boolean(user)}/>;
}
