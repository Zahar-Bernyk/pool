import 'server-only';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { createAdminClient } from './supabase/admin';

// ───────────────────────────────────────────────────────────────
// Надсилання iOS пуш-сповіщень через APNs (HTTP/2, токен-автентифікація).
// Змінні середовища (додаються у Vercel):
//   APNS_KEY_ID      — ID ключа APNs (.p8)
//   APNS_TEAM_ID     — Apple Team ID
//   APNS_BUNDLE_ID   — Bundle ID застосунку (напр. com.folditgroup.PidhoretskyyAdmin)
//   APNS_PRIVATE_KEY — вміст .p8 (з \n або справжніми переносами рядків)
//   APNS_ENV         — 'production' (default) або 'sandbox' (для запуску з Xcode на пристрій)
// Якщо змінні не задані — функції тихо нічого не роблять.
// ───────────────────────────────────────────────────────────────

export function apnsConfigured(): boolean {
  return Boolean(
    process.env.APNS_KEY_ID &&
      process.env.APNS_TEAM_ID &&
      process.env.APNS_BUNDLE_ID &&
      process.env.APNS_PRIVATE_KEY
  );
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

let cachedJwt = '';
let cachedAt = 0;

function providerToken(): string {
  // APNs дозволяє перевикористовувати токен до 60 хв — кешуємо на 45 хв.
  if (cachedJwt && Date.now() - cachedAt < 45 * 60 * 1000) return cachedJwt;

  const kid = process.env.APNS_KEY_ID!;
  const iss = process.env.APNS_TEAM_ID!;
  const key = (process.env.APNS_PRIVATE_KEY || '').replace(/\\n/g, '\n');

  const header = b64url(Buffer.from(JSON.stringify({ alg: 'ES256', kid })));
  const claims = b64url(Buffer.from(JSON.stringify({ iss, iat: Math.floor(Date.now() / 1000) })));
  const signingInput = `${header}.${claims}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });

  cachedJwt = `${signingInput}.${b64url(sig)}`;
  cachedAt = Date.now();
  return cachedJwt;
}

export async function pushToTokens(tokens: string[], title: string, body: string, options?:{destination?:'ops_calendar';collapseId?:string;hotel?:'manor'|'opal';day?:string}): Promise<string[]> {
  const host =
    process.env.APNS_ENV === 'sandbox'
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com';

  const jwt = providerToken();
  const payload = JSON.stringify({ aps: { alert: { title, body }, sound: 'default', ...(!options?{badge:1}:{}) }, ...(options?.destination?{destination:options.destination,hotel:options.hotel,day:options.day}:{}) });
  const invalid: string[] = [];

  const client = http2.connect(host);
  client.on('error',()=>{});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const sends=Promise.all(
      tokens.map(
        (token) =>
          new Promise<void>((resolve) => {
            const req = client.request({
              ':method': 'POST',
              ':path': `/3/device/${token}`,
              authorization: `bearer ${jwt}`,
              'apns-topic': process.env.APNS_BUNDLE_ID!,
              'apns-push-type': 'alert',
              'apns-priority': '10',
              'content-type': 'application/json',
              ...(options?.collapseId?{'apns-collapse-id':options.collapseId}:{}),
            });
            let status = 0;
            let responseText='';
            req.on('response', (h) => {
              status = Number(h[':status']) || 0;
            });
            req.on('data', (chunk) => {if(responseText.length<1024)responseText+=String(chunk);});
            req.on('end', () => {
              // Keep tokens on configuration errors, e.g. a wrong APNs topic.
              let reason='';
              try {reason=JSON.parse(responseText).reason;}catch{}
              if(status===410||(status===400&&reason==='BadDeviceToken'))invalid.push(token);
              resolve();
            });
            req.on('error', () => resolve());
            req.write(payload);
            req.end();
          })
      )
    );
    await Promise.race([sends,new Promise<void>(resolve=>{timer=setTimeout(resolve,4500);})]);
  } finally {
    if(timer)clearTimeout(timer);
    client.destroy();
  }
  return invalid;
}

/** Надіслати пуш усім зареєстрованим пристроям адмінів. */
export async function notifyDevices(title: string, body: string): Promise<void> {
  if (!apnsConfigured()) return;
  try {
    const supabase = createAdminClient();
    const [legacy,scoped]=await Promise.all([
      supabase.from('device_tokens').select('token'),
      process.env.APNS_BUNDLE_ID==='com.folditgroup.pmaietok'?supabase.from('ops_push_recipients').select('token').limit(100):null,
    ]);
    const staff=new Set<string>((scoped?.data||[]).map((row:{token:string})=>row.token));
    const older=(legacy.data||[]).map((row:{token:string})=>row.token).filter(token=>!staff.has(token));
    const [legacyInvalid,staffInvalid]=await Promise.all([
      older.length?pushToTokens(older,title,body):[],
      staff.size?pushToTokens([...staff],title,'Деталі доступні після входу в PMaietok.',{}):[],
    ]);
    if(legacyInvalid.length)await supabase.from('device_tokens').delete().in('token',legacyInvalid);
    if(staffInvalid.length)await supabase.from('ops_push_devices').delete().in('token',staffInvalid);
  } catch {
    // пуш ніколи не має ламати основний потік
  }
}
