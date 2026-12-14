import { getStaff } from '@/lib/events/auth';
import { opsJson } from '@/lib/ops/server';
import { allow } from '@/lib/rate-limit';
import { journalActor, journalHostAllowed } from '@/lib/reservations/auth';
import { journalHost } from '@/lib/reservations/types';
import { createAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const maxBytes = 3_400_000;
const invalid = () => opsJson({error:'Не вдалося прочитати аудіо. Запишіть повідомлення ще раз.'},400);
const tooLarge = () => opsJson({error:'Запис завеликий. Спробуйте коротше повідомлення.'},413);
const busy = () => opsJson({error:'Забагато запитів. Спробуйте за хвилину.'},429);
const unavailable = () => opsJson({error:'Розпізнавання тимчасово недоступне. Спробуйте пізніше.'},503);
const denied = () => opsJson({error:'Увійдіть у робочий акаунт.'},401);

// Check the enclosing ISO BMFF boxes of the app's AAC recordings, including
// extended-size mdat. The transcription service handles the actual decoding.
function isVoiceClip(bytes: Uint8Array) {
  const data = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let audio = false, media = false;
  for (let i=0; i<data.length;) {
    if (data.length-i < 8) return false;
    const type = data.toString('latin1',i+4,i+8);
    const size = data.readUInt32BE(i);
    const header = size === 1 ? 16 : 8;
    if (data.length-i < header) return false;
    const length = size === 1 ? Number(data.readBigUInt64BE(i+8)) : size || data.length-i;
    if (length < header || length > data.length-i) return false;
    const box = data.subarray(i+header,i+length);
    if (i === 0 && (type !== 'ftyp' || box.length < 8 ||
        !['M4A ','isom','mp41','mp42'].includes(box.toString('latin1',0,4)))) return false;
    if (type === 'moov') {
      if (box.includes('vide') || !box.includes('soun') || !box.includes('mp4a')) return false;
      audio = true;
    }
    if (type === 'mdat' && box.length > 0) media = true;
    i += length;
  }
  return audio && media;
}

async function readClip(req: Request) {
  const value = req.headers.get('content-length');
  if (value !== null && !/^\d+$/.test(value)) return invalid();
  const limit = value === null ? maxBytes : Number(value);
  if (limit > maxBytes) return tooLarge();
  if (!limit || !req.body || req.signal.aborted) return invalid();
  // Count the actual bytes even when Content-Length is absent or inaccurate.
  const reader = req.body.getReader();
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > limit) {
        void reader.cancel().catch(()=>{});
        return tooLarge();
      }
      bytes.set(chunk.value,offset);
      offset += chunk.value.length;
    }
  } catch { return invalid(); }
  finally { reader.releaseLock(); }
  const clip = bytes.subarray(0,offset);
  if ((value !== null && offset !== limit) || !isVoiceClip(clip)) return invalid();
  return new Blob([clip],{type:'audio/mp4'});
}

async function transcribe(clip: Blob, key: string, signal: AbortSignal) {
  const form = new FormData();
  form.set('file',clip,'voice.m4a');
  form.set('model','gpt-transcribe');
  form.append('languages[]','uk');
  form.append('keywords[]','Підгорецький Маєток');
  form.append('keywords[]','Опал');
  const send = () => fetch('https://api.openai.com/v1/audio/transcriptions',{
    method:'POST',signal,redirect:'error',cache:'no-store',
    headers:{Authorization:'Bearer '+key},body:form,
  });
  let response = await send();
  // Retry only if the project explicitly lacks this model. Never repeat a
  // timed-out request, a quota error, or a completed transcription.
  if (response.status === 404 && (await response.json())?.error?.code === 'model_not_found') {
    form.set('model','gpt-4o-mini-transcribe');
    form.delete('languages[]');
    form.delete('keywords[]');
    form.set('language','uk');
    response = await send();
  }
  if (!response.ok) return unavailable();
  const result = await response.json();
  if (typeof result?.text !== 'string') return unavailable();
  const text = result.text.trim();
  if (!text) return opsJson({error:'Не вдалося розчути слова. Запишіть повідомлення ще раз.'},422);
  // Only return an editable transcript. Never feed an utterance directly to a write tool.
  return opsJson({text});
}

export async function POST(req: Request) {
  if (!journalHostAllowed()) return opsJson({error:'Недоступно.'},404);
  if (req.headers.get('origin') !== 'https://'+journalHost || req.headers.get('sec-fetch-site') === 'cross-site')
    return opsJson({error:'Некоректне джерело.'},403);
  if (!/^Bearer [^\s,]+$/i.test(req.headers.get('authorization') || '')) return denied();
  try {
    const staff = await getStaff(req,true);
    if (!staff) return denied();
    if (req.headers.get('content-type')?.trim().toLowerCase() !== 'audio/mp4' ||
        (req.headers.get('content-encoding') || 'identity') !== 'identity')
      return opsJson({error:'Потрібен аудіозапис M4A.'},415);
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return unavailable();
    const actor = journalActor(staff.email.toLowerCase());
    if (!allow('transcribe:'+actor,8)) return busy();
    const clip = await readClip(req);
    if (!(clip instanceof Blob)) return clip;
    if (req.signal.aborted) return invalid();
    const slot = await createAdminClient().rpc('ops_take_ai_slot',{p_actor:actor});
    if (slot.error || typeof slot.data !== 'boolean') return unavailable();
    if (!slot.data) return busy();
    const signal = AbortSignal.any([req.signal,AbortSignal.timeout(45_000)]);
    return await transcribe(clip,key,signal);
  } catch { return unavailable(); }
}
