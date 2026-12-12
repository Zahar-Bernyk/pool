const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const modules = new Map();
const sent = [];
let mailAvailable = true;
let guestMails = 0;
let notifications = 0;
let checkout = 0;
const booking = {
  id: '00000000-0000-0000-0000-000000000090', code: 'HR-TEST', name: 'Олена <Коваль>',
  phone: '+380974625197', room: 23, category: 'standard-plus-sofa', check_in: '2027-01-08',
  check_out: '2027-01-10', nights: 2, guests: 2, extra_bed: false, amount: 3600,
  manual: false, paid: false, status: 'active', liqpay_waiting: false,
};
const receipt = { booking_id: booking.id, email: 'guest@example.com', receipt: null, started_at: null, sent_at: null };

const db = {
  from(table) {
    const row = { room_bookings: booking, room_booking_confirmations: receipt }[table];
    assert(row);
    const filters = [];
    let updates;
    const result = () => {
      if (!filters.every(([k,v]) => row[k] === v)) return {data:null,error:null};
      if (updates) Object.assign(row,updates);
      return {data:{...row},error:null};
    };
    const query = {
      select(){ return query; }, eq(k,v){ filters.push([k,v]); return query; },
      is(k,v){ filters.push([k,v]); return query; }, update(v){ updates=v; return query; },
      maybeSingle:async()=>result(), then: (s, f) => Promise.resolve(result()).then(s,f),
    };
    return query;
  },
};
const mocked = {
  'server-only': {},
  '@/lib/supabase/admin': {createAdminClient:()=>db},
  '@/lib/liqpay': {liqpayConfigured:()=>true,liqpaySignature:()=> 'fixture-signature',buildLiqpayCheckout:()=>({data:'fixture',signature:'fixture'})},
  '@/lib/notify': {notifyAdmin:async()=>{notifications++;},roomBookingMessage:()=>''},
  '@/lib/apns': {notifyDevices:async()=>{}},
  '@/lib/email': {emailConfigured:()=>true},
  '@/lib/room-booking-service': {createRoomBooking:async(input,paid,email)=>{
    checkout++; assert.equal(paid,false); assert.equal(email,'guest@example.com');
    return {ok:true,booking};
  }},
};
function load(file) {
  const abs = path.resolve(root, file);
  if (modules.has(abs)) return modules.get(abs).exports;
  const m = {exports:{}};
  modules.set(abs,m);
  const src = ts.transpileModule(fs.readFileSync(abs,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const local = (specifier) => {
    if (specifier in mocked) return mocked[specifier];
    if (specifier.startsWith('@/')) return load(specifier.slice(2)+'.ts');
    if (specifier.startsWith('.')) return load(path.resolve(path.dirname(abs),specifier+'.ts'));
    return require(specifier);
  };
  new Function('require','exports','module',src)(local,m.exports,m);
  return m.exports;
}

async function main() {
  assert.equal(process.env.NODE_ENV, undefined, 'Run only with isolated test configuration.');
  process.env.LIQPAY_PUBLIC_KEY = 'fixture-merchant';
  process.env.RESEND_API_KEY = 'fixture-mail-key';
  process.env.EMAIL_FROM = 'Fixture <hotel@example.com>';
  const realFetch = global.fetch;
  global.fetch = async(url,opts)=>{
    assert.equal(url,'https://api.resend.com/emails');
    sent.push({key:opts.headers['Idempotency-Key'],body:JSON.parse(opts.body)});
    if (!mailAvailable) return new Response('{}',{status:503});
    guestMails++;
    return new Response('{"id":"test-mail-id"}',{status:200});
  };
  try {
    const create = load('app/api/rooms/payment/create/route.ts').POST;
    const cb = load('app/api/rooms/payment/callback/route.ts').POST;
    const createReq = (body) => new Request('http://example.test/api/rooms/payment/create',{method:'POST',body:JSON.stringify(body)});
    const {phone,name,category,check_in,check_out,guests} = booking;
    const form = {phone,name,category,check_in,check_out,guests};
    assert.equal((await create(createReq(form))).status,400);
    assert.equal((await create(createReq({...form,email:'incorrect'}))).status,400);
    assert.equal(checkout,0);
    const valid = await create(createReq({...form,email:' guest@example.com '}));
    assert.equal(valid.status,200); assert.equal(checkout,1);
    assert(!JSON.stringify(await valid.json()).includes('guest@example.com'));

    const fixture = (status, override={}) => {
      const body = new URLSearchParams({
        data:Buffer.from(JSON.stringify({order_id:'HR-TEST',action:'pay',public_key:'fixture-merchant',currency:'UAH',amount:3600,status,...override})).toString('base64'),
        signature:'fixture-signature',
      });
      return new Request('http://example.test/api/rooms/payment/callback',{method:'POST',body});
    };
    assert.equal((await cb(new Request('http://example.test/api/rooms/payment/callback',{method:'POST',body:new URLSearchParams()}))).status,400);
    assert.equal((await cb(fixture('success',{amount:3500}))).status,400);
    assert.equal((await cb(fixture('sandbox'))).status,200);
    assert.equal((await cb(fixture('processing'))).status,200);
    assert.equal((await cb(fixture('wait_accept'))).status,200);
    assert.equal(booking.liqpay_waiting,true);
    assert.equal(booking.paid,false);
    assert.equal(sent.length,0);

    mailAvailable = false;
    assert.equal((await cb(fixture('success'))).status,503);
    assert.equal(booking.paid,true);
    assert.equal(booking.liqpay_waiting,false);
    assert.equal(notifications,1);
    assert.equal(receipt.sent_at,null);
    assert.equal(guestMails,0);
    booking.name = 'Edited guest';
    mailAvailable = true;
    assert.equal((await cb(fixture('success'))).status,200);
    assert.equal((await cb(fixture('success'))).status,200);
    assert.equal(notifications,1); assert.equal(guestMails,1); assert(receipt.sent_at);
    assert.deepEqual(sent[0],sent[1], 'Retries retain the same receipt and delivery key.');
    assert.equal(sent[1].body.to[0],'guest@example.com');
    assert.match(sent[1].body.html,/&lt;Коваль&gt;/);
    assert.match(sent[1].body.html,/Прокласти маршрут/);
    assert.match(sent[1].body.text,/Покажіть код бронювання на рецепції/);

    Object.assign(booking, {paid:false,status:'active'});
    assert.equal((await cb(fixture('failure'))).status,200);
    assert.equal(booking.status,'cancelled');
    assert.equal((await cb(fixture('success'))).status,200);
    assert.equal(booking.paid,false);
    assert.equal(guestMails,1);
    if(process.argv[2])fs.writeFileSync(process.argv[2],sent[1].body.html);
    console.log('Room confirmation checks passed (local fixtures, no payment or live email).');
  } finally { global.fetch = realFetch; }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
