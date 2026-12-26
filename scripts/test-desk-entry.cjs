// Offline route and first-paint checks. Use the real desk and chat components.
// Guard the lazy boundaries without opening a network connection or a user session.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const ts = require('typescript');
const root = path.join(__dirname, '..');
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const blank = () => null;
function load(file, mocks = {}) {
  const code = fs.readFileSync(path.join(root, file), 'utf8');
  const {outputText} = ts.transpileModule(code, {fileName:file, compilerOptions:{
    module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX, target:ts.ScriptTarget.ES2022
  }});
  const exports = {};
  const local = key => {
    if (Object.hasOwn(mocks,key)) return mocks[key];
    if (key.endsWith('.module.css')) return {default:{}};
    if (key === 'react' || key === 'react/jsx-runtime') return require(key);
    assert.fail('Unexpected dependency '+key);
  };
  Function('exports','require','fetch',outputText)(exports,local,() => assert.fail('Unexpected request'));
  return exports;
}

async function main() {
  const ops = load('lib/ops/types.ts');
  const desk = (file, mocks = {}) => load('app/admin/desk/'+file+'.tsx', {
    '@/lib/ops/types':ops, ...mocks
  });
  const {default:PaymentReport} = desk('PaymentReport', {
    './Icon':desk('Icon'),
    './payment-summary':load('app/admin/desk/payment-summary.ts', {'@/lib/ops/types':ops})
  });
  const {WebDesk} = desk('WebDesk', {
    react: {...React, lazy: () => props => props.section ? null : React.createElement(PaymentReport)},
    '@/lib/supabase/client':{}, '@/lib/reservations/types':{journalHost:'example.invalid'},
    '@/app/reservations/journal':{Journal:blank}, '@/app/ops-forclients/ops-board':{OpsBoard:blank},
    './Overview':{Overview:blank}, './DeskChat':{DeskChat:blank}, './Icon':desk('Icon')
  });
  const staff = {email:'operator@example.invalid',name:'Operator',aiEnabled:true};
  const redirected = new Error('redirect');
  let signedIn = false;
  let role = 'superadmin';
  const {default:AdminPage} = load('app/admin/page.tsx', {
    'next/navigation':{redirect:location => {
      assert.equal(location,'/admin/login');
      throw redirected;
    }},
    '@/lib/supabase/auth':{getAdminEmail: async () => signedIn ? staff.email : null},
    '@/lib/events/auth':{getStaff: async () => role && {...staff,role}},
    '@/lib/ops/types':ops,'./desk/WebDesk':{WebDesk}
  });
  const page = async view => renderToStaticMarkup(await AdminPage({searchParams:{view}}));
  await assert.rejects(page('report'), e => e === redirected);
  signedIn = true;
  for (role of ['superadmin','admin',null]) {
    // A hotel admin may have no separate journal profile. The report still
    // mounts its own lock in the admin console, never on the journal host.
    const request = await page('report');
    assert.match(request,/<h1>Звіт<\/h1>/);
    assert.match(request,/type="password"/);
    assert.doesNotMatch(request,/₴|Оплачено разом/);
    for (const view of ['home','pool','hotel','calendar','chat']) {
      assert.doesNotMatch(await page(view), /type="password"/);
    }
    const external = render(WebDesk, {...staff, role, site:'reservations', initialView:'report'});
    assert.doesNotMatch(external, /type="password"/);
    assert.match(external, /href="https:\/\/pidgoretskyymaietok\.com\/admin\?view=report"/);
  }

  const {DeskChat} = desk('DeskChat', {
    '@/app/ops-forclients/ops-batch':{default:blank}, './VoiceNote':{VoiceNote:blank},
    './ChatStarterDeck':desk('ChatStarterDeck'),
    './chat-request':{requestMode:() => ({min:1,limit:1200})}
  });
  for (const hotel of ['manor','opal']) {
    for (const journal of [false,true]) {
      const historyRef = {current:{hotel,journal,text:'',group:false,turns:[]}};
      const first = render(DeskChat,{hotel,day:'2027-06-18',aiEnabled:true,historyRef});
      assert.match(first,/<textarea/);
      assert.doesNotMatch(first,/type="date"|type="month"|Обрана дата|\d+ (?:ніч|ночі|ночей)|18\.06\.2027/);
      assert.match(first,/role="log"/);
      const commands = first.split('aria-label="Швидкі команди"')[1]?.split('</div>')[0];
      assert.ok(commands, 'Quick commands are available');
      assert.equal((commands.match(/<button /g) || []).length, 3);
      assert.doesNotMatch(first, /Чим допомогти|Вільні номери|Доброго ранку|<h[1-6]/);
      assert.doesNotMatch(first,/<article/);
    }
  }
  console.log('Desk report routing, session roles, journal boundaries and minimal chat entry passed.');
}
main().catch(error => {console.error(error);process.exitCode=1;});
