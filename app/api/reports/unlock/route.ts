import {scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {reportAccount,paymentSummary} from '@/lib/reports/summary';
import {opsInput,opsJson} from '@/lib/ops/server';
import {allow} from '@/lib/rate-limit';

// Preserve the existing second screen lock without shipping its value to
// the browser. The underlying APIs independently check the admin account.
const derive=promisify(scrypt);
export const runtime='nodejs';
export async function POST(req:Request) {
  try {
    return await unlock(req);
  } catch {
    return opsJson({ok:false,error:'Не вдалося отримати звіт. Спробуйте ще раз.'},503);
  }
}

async function unlock(req:Request) {
  const account=await reportAccount(req);
  if(!account)return opsJson({ok:false},401);
  const {email,db}=account;
  const input=await opsInput(req,1024);
  if(typeof input?.password!=='string'||!input.password||input.password.length>128)return opsJson({ok:false},400);
  if(!allow('report-lock:'+email.toLowerCase(),6))return opsJson({ok:false},429);
  const salt=Buffer.from('dd0323c684a34f59c82bc211037d10b4','hex');
  const verified=Buffer.from('b40bb575d964e707d1b04fdf0dfc769df7c7a684a1950762b04957839d6841a2','hex');
  const actual=await derive(input.password,salt,verified.length) as Buffer;
  const ok=timingSafeEqual(verified,actual);
  if(!ok)return opsJson({ok:false},403);
  if(input.summary!==true)return opsJson({ok:true});
  return opsJson({ok:true,...await paymentSummary(db)});
}
