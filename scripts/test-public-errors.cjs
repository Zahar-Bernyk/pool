// Offline checks only. Production modules never receive credentials or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const source = name => fs.readFileSync(name, 'utf8');
const detail = 'internal_provider_detail_for_test';
const id = '12345678-1234-1234-1234-123456789012';
const db = {
  from() { return this; }, select() { return this; }, eq() { return this; },
  async maybeSingle() { return {data: {id, name: 'Test', paid: true, status: 'active', amount: 1}}; },
  async insert() { return {error: {message: detail}}; },
};
const modules = {
  'server-only': {}, 'next/server': {NextResponse: Response},
  '@/lib/supabase/admin': {createAdminClient: () => db}, '@/lib/supabase/auth': {},
  '@/lib/rate-limit': {clientIp: () => 'test', allow: () => true},
  '@/lib/rooms': {categoryById: () => null}, '@/lib/dates': {fmtDate: () => '', kyivInstant: () => ''},
  '@/lib/pkpass': {walletConfigured: () => true, buildPkpass: () => {throw Error(detail);}},
  './email-check': {isValidEmail: () => true},
  resend: {Resend: class {emails = {send: async () => ({error: {message: detail}})};}},
};
function load(file) {
  const {outputText} = ts.transpileModule(source(file), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  const exports = {};
  Function('require','exports','process','fetch', outputText)(key => {
    assert.ok(Object.hasOwn(modules, key), key);
    return modules[key];
  }, exports, {env: {RESEND_API_KEY: 'test', EMAIL_FROM: 'test'}}, () => assert.fail('network'));
  return exports;
}
async function checks() {
  for (const file of ['lib/supabase/admin.ts','lib/email.ts','lib/pkpass.ts','lib/liqpay.ts']) {
    assert.match(source(file), /^import 'server-only';/);
  }
  for (const file of [...fs.readdirSync('app/api', {recursive: true}).filter(f => f.endsWith('route.ts')).map(f=>'app/api/'+f),
                      'lib/booking-service.ts','lib/room-booking-service.ts']) {
    assert.doesNotMatch(source(file), /(?:message|error):\s*(?:(?:\w*[Ee]rr(?:or)?|e)\.message\b|msg\b|String\(e\))/, file);
  }
  const vacancies = load('app/api/vacancies/route.ts');
  const r = await vacancies.POST({json:async()=>({position:'cook',first_name:'A',last_name:'B',age:25,
    residence:'C',experience:'D',contact:'E',skills:'F'})});
  assert.equal(r.status, 500);
  const result = await r.json();
  assert.equal(result.error, 'DB');
  assert.ok(!JSON.stringify(result).includes(detail));
  const wallet = load('app/api/wallet/route.ts');
  const raw = await wallet.GET({url:'https://test.invalid/?debug=1'});
  assert.equal(raw.status, 403);
  assert.doesNotMatch(await raw.text(), /PASS_|configured/);
  const failure = await wallet.GET({url:'https://test.invalid/?code=HR-1234&t='+id});
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), new RegExp(detail));
  const mail = await load('lib/email.ts').sendGuestEmail({to:'test@example.invalid',subject:'Test',heading:'Test',intro:'Test',code:'test',rows:[]});
  assert.deepEqual(mail, {ok:false,error:'EMAIL_DELIVERY_FAILED'});
  for (const [prefix,code] of [['rooms/','HR'],['','PM']]) {
    const status = load('app/api/'+prefix+'payment/status/route.ts');
    for (const token of ['',id.replace('1','9'),id]) {
      const statusResponse = await status.GET({url:'https://test.invalid/?code='+code+'-1234&t='+token});
      assert.equal(statusResponse.headers.get('cache-control'),'private, no-store');
      const {booking} = await statusResponse.json();
      assert.equal('id' in booking, false);
      assert.equal(booking.name, token===id?'Test':undefined);
    }
  }
  const headers = await require('../next.config.js').headers();
  for (const path of ['/hotel','/booking']) assert.ok(headers.some(rule => rule.source === path &&
    rule.headers.some(h => h.key === 'Referrer-Policy' && h.value === 'no-referrer')));
  console.log('Public error, wallet, mail and ticket privacy checks passed');
}
checks().catch(error => { console.error(error); process.exitCode = 1; });
