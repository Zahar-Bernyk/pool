import { opsJson } from '@/lib/ops/server';
import { allow } from '@/lib/rate-limit';
import { journalActor, journalStaff } from '@/lib/reservations/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const maxBytes = 3_400_000;
const invalid = () => opsJson({error:'Не вдалося прочитати аудіо. Запишіть повідомлення ще раз.'}, 400);
const tooLarge = () => opsJson({error:'Запис завеликий. Запишіть коротше повідомлення.'}, 413);
const busy = () => opsJson({error:'Забагато запитів. Спробуйте за хвилину.'}, 429);
const unavailable = () => opsJson({error:'Розпізнавання тимчасово недоступне. Спробуйте пізніше.'}, 503);

// Browser MediaRecorder emits Opus/WebM or fragmented AAC/MP4. Check the
// container and audio track before charging a slot. Decoding is upstream.
function audioOnly(data: Buffer, type: string) {
  if (type === 'audio/webm') {
    if (data.length < 32 || data.readUInt32BE(0) !== 0x1a45dfa3) return false;
    const cluster = data.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
    if (cluster < 0 || cluster + 8 >= data.length) return false;
    const header = data.subarray(0, cluster);
    return header.subarray(0, 128).includes('webm') && header.includes('A_OPUS') && !header.includes('V_');
  }
  let audio = false, media = false;
  for (let i = 0; i < data.length;) {
    if (data.length - i < 8) return false;
    const tag = data.toString('latin1', i + 4, i + 8);
    const size = data.readUInt32BE(i);
    const header = size === 1 ? 16 : 8;
    if (data.length - i < header) return false;
    const length = size === 1 ? Number(data.readBigUInt64BE(i + 8)) : size || data.length - i;
    if (length < header || length > data.length - i) return false;
    const box = data.subarray(i + header, i + length);
    if (i === 0 && (tag !== 'ftyp' || box.length < 8 ||
      !/^(M4A |isom|iso[2-9]|mp4[12]|dash)$/.test(box.toString('latin1', 0, 4)))) return false;
    if (tag === 'moov') {
      if (box.includes('vide') || !box.includes('soun') || !box.includes('mp4a')) return false;
      audio = true;
    }
    if (tag === 'mdat' && box.length) media = true;
    i += length;
  }
  return audio && media;
}

async function readAudio(req: Request, type: string) {
  const declared = req.headers.get('content-length');
  if (declared !== null && !/^\d+$/.test(declared)) return invalid();
  const limit = declared === null ? maxBytes : Number(declared);
  if (limit > maxBytes) return tooLarge();
  if (!limit || !req.body || req.signal.aborted) return invalid();
  const bytes = new Uint8Array(limit);
  let length = 0;
  const reader = req.body.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.length > limit) {
        void reader.cancel().catch(() => {});
        return tooLarge();
      }
      bytes.set(chunk.value, length);
      length += chunk.value.length;
    }
  } catch {
    return invalid();
  } finally {
    reader.releaseLock();
  }
  if (req.signal.aborted || (declared !== null && limit !== length) ||
    !audioOnly(Buffer.from(bytes.buffer, 0, length), type)) return invalid();
  return new Blob([bytes.subarray(0, length)], {type});
}

// This endpoint accepts same-origin staff cookies only. Native apps keep
// their separate Bearer-only route and its narrower M4A contract.
export async function POST(req: Request) {
  const host = req.headers.get('host');
  const origin = req.headers.get('origin');
  const site = req.headers.get('sec-fetch-site');
  const local = process.env.VERCEL_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host || '');
  if (!host || (origin !== 'https://' + host && !(local && origin === 'http://' + host)) ||
    (site !== null && site !== 'same-origin') || req.headers.has('authorization')) {
    return opsJson({error:'Некоректне джерело.'}, 403);
  }
  try {
    const staff = await journalStaff(req);
    if (!staff) return opsJson({error:'Увійдіть у робочий акаунт.'}, 401);
    if (staff.role !== 'superadmin') return opsJson({error:'Недостатньо прав.'}, 403);

    const type = req.headers.get('content-type')?.toLowerCase();
    if ((type !== 'audio/webm' && type !== 'audio/mp4') ||
        (req.headers.get('content-encoding') ?? 'identity') !== 'identity') {
      return opsJson({error:'Непідтримуваний формат аудіо.'}, 415);
    }
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return unavailable();
    const actor = journalActor(staff.email.toLowerCase());
    if (!allow('transcribe:' + actor, 8)) return busy();
    const clip = await readAudio(req, type);
    if (!(clip instanceof Blob)) return clip;
    const slot = await createAdminClient().rpc('ops_take_ai_slot', {p_actor:actor});
    if (slot.error || typeof slot.data !== 'boolean') return unavailable();
    if (!slot.data) return busy();
    if (req.signal.aborted) return invalid();

    const form = new FormData();
    form.set('file', clip, type === 'audio/mp4' ? 'voice.m4a' : 'voice.webm');
    form.set('model', 'gpt-4o-mini-transcribe');
    form.set('language', 'uk');
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method:'POST', body:form, headers:{Authorization:'Bearer ' + key},
      cache:'no-store', redirect:'error', signal:AbortSignal.any([req.signal, AbortSignal.timeout(45_000)]),
    });
    if (response.status === 429) return busy();
    if (!response.ok) return unavailable();
    const result = await response.json();
    if (typeof result?.text !== 'string') return unavailable();
    const text = result.text.trim();
    if (!text) return opsJson({error:'Не вдалося розчути слова. Запишіть повідомлення ще раз.'}, 422);
    return opsJson({text});
  } catch {
    return unavailable();
  }
}
