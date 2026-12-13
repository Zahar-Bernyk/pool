import 'server-only';
import {createAdminClient} from '@/lib/supabase/admin';
import {hotelNames,isoDate,roomLabel,type Change,type Hotel} from './types';
import {apnsConfigured,pushToTokens} from '@/lib/apns';

const labels:Record<Change['action'],string>={
  book:'Нове бронювання',edit:'Бронювання оновлено',cancel:'Бронювання скасовано',
  close:'Номер закрито',open:'Номер відкрито',
};

export async function notifyCalendarChange(changeId:string,hotel:Hotel,change:Change) {
  if(!apnsConfigured()||process.env.APNS_BUNDLE_ID!=='com.folditgroup.pmaietok')return;
  if(process.env.VERCEL_ENV==='preview')return;
  try {
    const db=createAdminClient();
    const devices=await db.from('ops_push_recipients').select('token').limit(100);
    if(devices.error||!devices.data?.length)return;

    // A replay of the same versioned write should not flash another alert.
    const claimed=await db.from('ops_push_events').upsert({change_id:changeId},{onConflict:'change_id',ignoreDuplicates:true})
      .select('change_id').maybeSingle();
    if(claimed.error||!claimed.data)return;

    const audit=change.action==='cancel'?await db.from('ops_changes').select('prior').eq('id',changeId).eq('hotel',hotel).maybeSingle():null;
    const room=change.room??audit?.data?.prior?.room;
    const day=change.check_in??audit?.data?.prior?.check_in;
    const roomRecord=Number.isInteger(room)?await db.from('ops_rooms').select('number,display_name').eq('hotel',hotel).eq('number',room).maybeSingle():null;
    const unit=roomRecord?.data?roomLabel(roomRecord.data):null;
    // No guest or payment details on the lock screen.
    const summary=[hotelNames[hotel],unit,isoDate(day)?day.split('-').reverse().join('.'):null].filter(Boolean).join(' · ');
    const invalid=await pushToTokens(
      devices.data.map(r=>r.token), labels[change.action],
      summary,
      {destination:'ops_calendar',collapseId:changeId,hotel,day:isoDate(day)?day:undefined},
    );
    if(invalid.length)await db.from('ops_push_devices').delete().in('token',invalid);
  } catch {
    // Push failure never changes the outcome of an already committed write.
  }
}

export async function notifyCalendarBatch(changeId:string,hotel:Hotel,changes:Change[]) {
  if(!apnsConfigured()||process.env.APNS_BUNDLE_ID!=='com.folditgroup.pmaietok'||process.env.VERCEL_ENV==='preview')return;
  try {
    const db=createAdminClient();
    const devices=await db.from('ops_push_recipients').select('token').limit(100);
    if(devices.error||!devices.data?.length)return;
    const claimed=await db.from('ops_push_events').upsert({change_id:changeId},{onConflict:'change_id',ignoreDuplicates:true})
      .select('change_id').maybeSingle();
    if(claimed.error||!claimed.data)return;
    const days=new Set(changes.map(c=>c.check_in));
    const first=changes[0]?.check_in;
    const invalid=await pushToTokens(devices.data.map(r=>r.token),'Оновлено шахматку',
      hotelNames[hotel],{destination:'ops_calendar',collapseId:changeId,hotel,day:days.size===1&&isoDate(first)?first:undefined});
    if(invalid.length)await db.from('ops_push_devices').delete().in('token',invalid);
  }catch{
    // A missed notification does not reverse a committed batch.
  }
}
