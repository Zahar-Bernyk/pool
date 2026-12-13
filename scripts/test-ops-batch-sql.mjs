import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {PGlite}=await import(process.env.OPS_PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const read=name=>readFileSync(new URL('../supabase/'+name,import.meta.url),'utf8');
await db.exec(`
create role anon;create role authenticated;create role service_role bypassrls;
create table room_bookings(id uuid default gen_random_uuid(),room integer,check_in date,check_out date,status text default 'active');
create table room_closures(room integer,start_date date,end_date date,weekdays int[]);
grant select on room_bookings,room_closures to service_role;
`);
for(const f of ['ops-chessboard.sql','ops-internal-booking.sql','ops-bulk-rebooking.sql'])await db.exec(read(f));
const a='00000000-0000-0000-0000-000000000001',b='00000000-0000-0000-0000-000000000002';
await db.query(`insert into ops_entries (id,hotel,room,check_in,check_out,kind,guests) values
($1,'manor',21,'2026-12-31','2027-01-04','booking',array['Тестовий Перший']),
($2,'manor',22,'2026-12-31','2027-01-04','booking',array['Тестовий Другий'])`,[a,b]);
await db.exec(`
insert into room_bookings(room,check_in,check_out) values (23,'2027-01-01','2027-01-03');
insert into room_closures values (null,'2026-12-30','2027-01-05','{}');
insert into ops_entries (hotel,room,check_in,check_out,kind) values ('manor',24,'2027-01-01','2027-01-02','closed');
set role service_role;
`);
const packetId='00000000-0000-0000-0000-000000000011',nextID='00000000-0000-0000-0000-000000000012';
const actor='00000000-0000-0000-0000-000000000100';
const patch=(who,room,guests='Тестовий Перший',override={})=>({action:'edit',id:who,version:1,room,guests:[guests],
  check_in:'2026-12-31',check_out:'2027-01-04',sharing:'private',...override});
const book=(room,guests,override={})=>({action:'book',room,guests,check_in:'2026-12-31',check_out:'2027-01-04',sharing:'private',...override});
const initial=[{id:a,room:21,version:1},{id:b,room:22,version:1}];
const swapped=[{id:a,room:22,version:2},{id:b,room:21,version:2}];
const snapshot=async()=> (await db.query("select id,room,version from ops_entries where kind='booking' order by id")).rows;
const audit=async()=> (await db.query('select count(*)::integer as count from ops_changes')).rows[0].count;
const batch=async(changes,preview,id=packetId)=> (await db.query('select ops_apply_batch($1,$2,$3,$4,$5) as result',
  [actor,'manor',id,JSON.stringify(changes),preview])).rows[0].result;
const swap=[patch(a,22),patch(b,21,'Тестовий Другий')];
assert.equal((await batch(swap,true)).ok,true);
assert.deepEqual(await snapshot(),initial);
assert.equal(await audit(),0);
assert.deepEqual(await batch([swap[0],patch(b,23,'Тестовий Другий')],false),{ok:false,row:2,code:'OPS_WEB_BOOKED'});
assert.deepEqual(await snapshot(),initial);
assert.equal(await audit(),0);
assert.equal((await batch([book(24,['Гість Третій'])],true)).code,'OPS_SHARING');
assert.equal((await batch([book(31,['Тестовий Перший'])],true)).code,'OPS_DUPLICATE');
assert.equal((await batch([book(31,['Гість Третій','Гість Четвертий','Гість П’ятий'])],true)).code,'OPS_INVALID');
assert.equal((await batch([book(41,['Гість Третій'],{sharing:'women'}),book(41,['Гість Четвертий'],{sharing:'men'})],true)).code,'OPS_SHARING');
assert.equal((await batch([book(41,['Гість Третій'],{sharing:'women'}),book(41,['Гість Четвертий'],{sharing:'women'})],true)).ok,true);
assert.equal((await batch([book(21,['Гість Третій'],{check_in:'2027-01-04',check_out:'2027-01-05'})],true)).ok,true);
assert.ok((await batch(swap,false)).ok);
assert.deepEqual(await snapshot(),swapped);
assert.equal(await audit(),3);
assert.ok((await batch(swap,false)).ok);
assert.equal(await audit(),3);
assert.equal((await batch(swap,true,nextID)).code,'OPS_STALE');
for(const role of ['anon','authenticated']){
  await db.exec('reset role;set role '+role);
  await assert.rejects(batch(swap,true),/permission denied/);
}
await db.close();
console.log('Verified atomic swaps, dry-run rollback, failures without partial writes, online bookings, closures, capacity, sharing, duplicate guests, checkout boundaries, idempotency, stale edits and database grants.');
