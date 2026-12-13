import 'server-only';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { createAdminClient } from '@/lib/supabase/admin';

const appID = 'com.folditgroup.pmaietok';
export type PushDestination = 'ops_calendar' | 'journal' | 'pool' | 'events' | 'shift' | 'test';
export type PushOptions = {
  destination?: PushDestination;
  testId?: string;
  collapseId?: string;
  hotel?: 'manor' | 'opal';
  day?: string;
};

type Ticket = { topic: string; bearer: string; expires: number; fingerprint: string };
let cached: Ticket | undefined;

// TestFlight and App Store share production APNs. Never send real alerts from
// a fork, preview, staging branch or local test pointing at production data.
function ticket(): Ticket | undefined {
  const { VERCEL_ENV, VERCEL_TARGET_ENV } = process.env;
  if (VERCEL_ENV !== 'production' || (VERCEL_TARGET_ENV && VERCEL_TARGET_ENV !== 'production')) return;
  if ((process.env.APNS_ENV?.trim().toLowerCase() || 'production') !== 'production') return;
  const kid = process.env.APNS_KEY_ID?.trim();
  const iss = process.env.APNS_TEAM_ID?.trim();
  const topic = process.env.APNS_BUNDLE_ID?.trim();
  const raw = process.env.APNS_PRIVATE_KEY?.trim();
  if (!kid || !iss || !topic || !raw || !/^[A-Z\d]{10}$/.test(kid) || !/^[A-Z\d]{10}$/.test(iss)) return;
  const fingerprint = crypto.createHash('sha256').update(kid + iss + raw).digest('hex');
  if (cached?.topic === topic && cached.fingerprint === fingerprint && cached.expires > Date.now()) return cached;
  try {
    // Accept a PEM file, a single line of escaped PEM or its base64 encoding.
    const value = raw.replace(/^(['"])([\s\S]*)\1$/, '$2');
    const pem = value.includes('-----BEGIN') ? value.replace(/\\r\\n|\\n|\r\n/g, '\n') : Buffer.from(value, 'base64').toString();
    const key = crypto.createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return;
    const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
    const input = encode({alg:'ES256', kid}) + '.' + encode({iss, iat:Math.floor(Date.now()/1000)});
    const signature = crypto.sign('sha256', Buffer.from(input), {key,dsaEncoding:'ieee-p1363'});
    cached = { topic, fingerprint, bearer: input + '.' + signature.toString('base64url'), expires: Date.now() + 45 * 60_000 };
    return cached;
  } catch { return; }
}

export const apnsConfigured = () => !!ticket();
export const staffPushConfigured = () => ticket()?.topic === appID;

type Result = 'accepted' | 'invalid' | 'retry' | 'limited' | 'configuration' | 'failed';
type Outcome = { result: Result; expiredAt?: number };
type Alert = { ticket: Ticket; payload: string; collapseId?: string };

// The deadline covers DNS, TLS and all streams. A timeout, HTTP/2 reset or
// missing status is never reported to an operator as a successful test.
async function sendBatch(tokens: string[], alert: Alert, timeout: number): Promise<Outcome[]> {
  const fallback: Outcome = {result:'failed'};
  const results = tokens.map(() => fallback);
  let client: http2.ClientHttp2Session;
  try { client = http2.connect('https://api.push.apple.com'); }
  catch { return results; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ended = new Promise<void>(resolve => {
    client.once('error', () => resolve());
    client.once('close', () => resolve());
    timer = setTimeout(resolve, timeout);
  });
  const sends = tokens.map((token, index) => new Promise<void>(resolve => {
    try {
      const stream = client.request({
        ':method':'POST', ':path':'/3/device/' + token,
        authorization:'bearer ' + alert.ticket.bearer,
        'apns-topic':alert.ticket.topic, 'apns-push-type':'alert', 'apns-priority':'10',
        'apns-expiration':String(Math.floor(Date.now()/1000) + 3600),
        'content-type':'application/json',
        ...(alert.collapseId ? {'apns-collapse-id':alert.collapseId} : {}),
      });
      let status = 0, body = '';
      stream.on('response', headers => { status = Number(headers[':status']); });
      stream.on('data', chunk => { if (body.length < 1024) body += String(chunk); });
      stream.once('error', () => resolve());
      stream.once('close', () => resolve());
      stream.once('end', () => {
        let reason: string | undefined, timestamp: number | undefined;
        try { ({ reason, timestamp } = JSON.parse(body)); } catch {}
        if (status === 200) results[index] = {result:'accepted'};
        else if (status === 410) results[index] = {result:'invalid',expiredAt:timestamp};
        else if (status === 429) results[index] = {result:reason === 'TooManyRequests' ? 'retry' : 'limited'};
        else if (status === 403 && reason === 'ExpiredProviderToken') {
          if (cached === alert.ticket) cached = undefined;
          results[index] = {result:'retry'};
        } else if (status === 403 || status === 400) {
          // BadDeviceToken can also mean production/sandbox mismatch.
          results[index] = {result:reason === 'BadDeviceToken' ? 'invalid' : 'configuration'};
        }
        // Do not immediately replay ambiguous failures or 5xx responses.
        resolve();
      });
      stream.end(alert.payload);
    } catch { resolve(); }
  }));
  try { await Promise.race([Promise.all(sends), ended]); }
  finally { clearTimeout(timer); client.destroy(); }
  return results;
}

export async function pushToTokens(tokens: string[], title: string, body: string, options: PushOptions = {}) {
  const credentials = ticket();
  const unique = [...new Set(tokens.filter(t => /^[0-9a-f]{32,200}$/i.test(t)))];
  const started = Date.now();
  const summary = {accepted:0, failed:0, limited:0, configuration:0, invalid:[] as { token:string; before:string }[]};
  if (!credentials) return {...summary, configuration:unique.length};
  const {collapseId, destination, hotel, day} = options;
  const payload = JSON.stringify({
    aps:{alert:{title,body},sound:'default',...(credentials.topic !== appID ? {badge:1} : destination==='ops_calendar' ? {'content-available':1} : {})},
    destination, hotel, day, testId:destination === 'test' ? options.testId : undefined,
  });
  const alert = {ticket:credentials, payload, collapseId};
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset,offset+100);
    const outcomes = await sendBatch(batch,alert,5000);
    const retry = batch.filter((_,i)=>outcomes[i].result==='retry');
    if (retry.length) {
      await new Promise(resolve=>setTimeout(resolve,1000));
      const renewed = ticket();
      if (renewed) {
        const next = await sendBatch(retry,{...alert,ticket:renewed},2000);
        retry.forEach((token,i)=>{outcomes[batch.indexOf(token)] = next[i];});
      }
    }
    outcomes.forEach(({result,expiredAt},i)=>{
      if (result === 'invalid') {
        const cutoff = typeof expiredAt==='number' && expiredAt>0 ? Math.min(started,expiredAt) : started;
        summary.invalid.push({token:batch[i],before:new Date(cutoff).toISOString()});
      } else if (result === 'retry') summary.limited++;
      else summary[result]++;
    });
  }
  return summary;
}

type DB = ReturnType<typeof createAdminClient>;
export type PushReport = Awaited<ReturnType<typeof pushToTokens>>;

export async function removeExpired(db: DB, report: PushReport, table='ops_push_devices') {
  // APNs can invalidate a token while the same phone registers again.
  for (const invalid of report.invalid) {
    const {error} = await db.from(table).delete().eq('token',invalid.token).lte('updated_at',invalid.before);
    if (error) console.warn('PMaietok push token cleanup failed');
  }
}

export async function staffTokens(db: DB, onlyJournal = false): Promise<string[]> {
  // Read active roles on every delivery. Journal data is superadmin-only.
  // Use indexed pagination, not a fixed limit on the number of devices.
  const tokens: string[] = [];
  const roles = onlyJournal ? await db.from('staff_roles').select('email').eq('active',true).eq('role','superadmin') : null;
  if (roles?.error) throw new Error('push roles unavailable');
  if (roles && !roles.data?.length) return [];
  for (;;) {
    const query = roles ? db.from('ops_push_devices').select('token')
      .in('staff_email',roles.data!.map(s=>s.email)).gte('updated_at',new Date(Date.now()-90*86400000).toISOString())
      : db.from('ops_push_recipients').select('token');
    if (tokens.length) query.gt('token',tokens[tokens.length-1]);
    const {data,error} = await query.order('token').limit(500);
    if (error || !data) throw new Error('push recipients unavailable');
    tokens.push(...data.map(d=>d.token));
    if (data.length < 500) return tokens;
  }
}

export function logDelivery(report: PushReport) {
  const {failed,configuration,limited,invalid} = report;
  if (failed || configuration || limited || invalid.length)
    console.warn('PMaietok push incomplete', {failed,configuration,limited,invalid:invalid.length});
}

// Keep the legacy payment API. Never include the original checkout body
// (names, payments or contacts) in a lock-screen notification.
export async function notifyDevices(title: string, _body: string, options: PushOptions = {}): Promise<void> {
  if (!apnsConfigured()) return;
  try {
    const db = createAdminClient();
    const staff = staffPushConfigured();
    const tokens = staff ? await staffTokens(db,options.destination==='journal') : (await db.from('device_tokens').select('token')).data?.map(t=>t.token) || [];
    if (!tokens.length) return;
    const report = await pushToTokens(tokens, title, 'Деталі доступні після входу в застосунок.', options);
    logDelivery(report);
    await removeExpired(db,report,staff?'ops_push_devices':'device_tokens');
  } catch { console.warn('PMaietok payment notification failed'); }
}
