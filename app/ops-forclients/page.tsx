import type { Metadata } from 'next';
import { getOpsUser } from '@/lib/ops/server';
import { OpsBoard, OpsLogin } from './ops-board';

export const dynamic='force-dynamic';
export const metadata:Metadata={title:'Шахматка готелів | Підгорецький Маєток',robots:{index:false,follow:false}};

export default async function Page() {
  const user=await getOpsUser();
  return user?<OpsBoard email={user.email||''}/>:<OpsLogin/>;
}
