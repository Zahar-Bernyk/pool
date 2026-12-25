'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './voice-note.module.css';

type Props = { onCancel: () => void; onResult: (text: string, send: boolean) => void };
type Phase = 'opening' | 'recording' | 'stopping' | 'ready' | 'sending' | 'failed';
const maxBytes = 3_400_000;
const maxSeconds = 8 * 60;
const formats = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm'];

function Icon({name}: {name: 'cancel' | 'stop' | 'play' | 'pause' | 'send'}) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    {name === 'stop' && <rect x="5" y="5" width="14" height="14" rx="2"/>}
    {name === 'cancel' && <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>}
    {name === 'play' && <path d="m7 4 13 8-13 8z"/>}
    {name === 'pause' && <path d="M6 5h4v14H6zM14 5h4v14h-4z"/>}
    {name === 'send' && <path d="M12 20V4M4.5 11.5 12 4l7.5 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>}
  </svg>;
}

// Metering is optional. Losing Web Audio support must not lose a recording.
function microphoneMeter(stream: MediaStream) {
  let context: AudioContext | undefined;
  const close = () => { void context?.close().catch(() => {}); };
  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    void context.resume().catch(() => {});
    const samples = new Uint8Array(analyser.fftSize);
    return {close, sample() {
      analyser.getByteTimeDomainData(samples);
      let energy = 0;
      for (const value of samples) energy += (value - 128) ** 2;
      return Math.min(26, 3 + 6 * Math.sqrt(Math.sqrt(energy / samples.length)));
    }};
  } catch {
    close();
    return null;
  }
}

export function VoiceNote({onCancel, onResult}: Props) {
  const [phase, setPhase] = useState<Phase>('opening');
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [bars, setBars] = useState<number[]>(() => Array(100).fill(3));
  const [send, setSend] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [clip, setClip] = useState<Blob | null>(null);
  const [source, setSource] = useState('');
  const player = useRef<HTMLAudioElement>(null);
  const pending = useRef<AbortController | null>(null);
  const finish = useRef<(sendToChat?: boolean) => void>();
  const discard = useRef<() => void>();
  const result = useRef(onResult);
  useEffect(() => { result.current = onResult; }, [onResult]);

  async function transcribe(audio: Blob, sendToChat: boolean) {
    if (pending.current) return;
    player.current?.pause();
    const request = new AbortController();
    pending.current = request;
    setError('');
    setPhase('sending');
    try {
      const response = await fetch('/api/reservations/voice-note', {
        method:'POST', body:audio, headers:{'Content-Type':audio.type}, signal:request.signal,
        credentials:'same-origin', mode:'same-origin', cache:'no-store', redirect:'error',
      });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (response.ok && typeof data?.text === 'string' && data.text.trim()) {
        result.current(data.text.trim(), sendToChat);
        return;
      }
      setError(typeof data?.error === 'string' ? data.error : 'Не вдалося розпізнати аудіо.');
    } catch {
      if (!request.signal.aborted) setError('Перевірте з’єднання та спробуйте ще раз.');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setPhase('ready');
      }
    }
  }

  useEffect(() => {
    let closed = false;
    let recorder: MediaRecorder | undefined;
    let stream: MediaStream | undefined;
    let progress: number | undefined;
    let timeout: number | undefined;
    let meter: ReturnType<typeof microphoneMeter> = null;
    let url = '';

    function release() {
      window.clearInterval(progress);
      window.clearTimeout(timeout);
      finish.current = undefined;
      if (recorder) {
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      stream?.getTracks().forEach(track => track.stop());
      meter?.close();
      meter = null;
    }
    function cleanup() {
      if (closed) return;
      closed = true;
      release();
      pending.current?.abort();
      pending.current = null;
      if (url) URL.revokeObjectURL(url);
    }
    function fail(message: string) {
      if (closed) return;
      release();
      setError(message);
      setPhase('failed');
    }
    async function open() {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        return fail('У цьому браузері немає доступу до запису. Спробуйте Safari або Chrome через HTTPS.');
      }
      try {
        const mimeType = formats.find(format => MediaRecorder.isTypeSupported(format));
        if (!mimeType) return fail('Браузер не підтримує запис WebM або MP4.');
        stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}, video:false});
        if (closed) return release();
        const media = new MediaRecorder(stream, {mimeType, audioBitsPerSecond:48_000});
        recorder = media;
        const chunks: Blob[] = [];
        let bytes = 0;
        // Undefined means local preview. Only the explicit arrow sets a destination.
        let destination: boolean | undefined;
        function stop(sendToChat?: boolean) {
          if (closed || media.state !== 'recording') return;
          destination = sendToChat;
          setPhase('stopping');
          media.stop();
        }
        finish.current = stop;
        media.ondataavailable = ({data}) => {
          if (!data.size || closed) return;
          bytes += data.size;
          if (bytes > maxBytes) return fail('Запис завеликий. Запишіть коротше повідомлення.');
          chunks.push(data);
          if (bytes >= maxBytes - 100_000) stop();
        };
        media.onerror = () => fail('Запис перервано. Спробуйте записати ще раз.');
        media.onstop = () => {
          release();
          if (closed) return;
          if (!bytes) return fail('Запис порожній. Спробуйте ще раз.');
          const audio = new Blob(chunks, {type:mimeType.split(';')[0]});
          url = URL.createObjectURL(audio);
          setClip(audio);
          setSource(url);
          setPhase('ready');
          if (destination !== undefined) void transcribe(audio, destination);
        };
        media.start(1000);
        meter = microphoneMeter(stream);
        setPhase('recording');
        const start = performance.now();
        progress = window.setInterval(() => {
          const height = meter?.sample() ?? 3;
          setBars(previous => [...previous.slice(1), height]);
          setSeconds(Math.floor((performance.now() - start) / 1000));
        }, 90);
        timeout = window.setTimeout(() => stop(), maxSeconds * 1000);
      } catch (e) {
        fail(e instanceof DOMException && e.name === 'NotAllowedError'
          ? 'Дозвольте доступ до мікрофона в налаштуваннях браузера.'
          : 'Не вдалося увімкнути мікрофон. Перевірте підключення й дозвіл на запис.');
      }
    }

    discard.current = cleanup;
    // Skip Strict Mode’s discarded mount before asking for microphone access.
    queueMicrotask(() => { if (!closed) void open(); });
    return cleanup;
  }, []);

  function togglePlayback() {
    const audio = player.current;
    if (!audio) return;
    if (!audio.paused) audio.pause();
    else void audio.play().catch(() => setError('Не вдалося відтворити запис.'));
  }
  const canSubmit = phase === 'recording' || phase === 'ready';
  const action = send ? 'Розпізнати й надіслати в чат' : 'Розпізнати та додати до чернетки';
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');

  return <div className={styles.note} role="group" aria-label="Голосове повідомлення">
    <div className={styles.controls} data-phase={phase}>
      <button type="button" aria-label="Скасувати запис" title="Скасувати запис"
        onClick={() => { discard.current?.(); onCancel(); }}><Icon name="cancel"/></button>
      {canSubmit ? <>
        <span className={styles.clock}>{clock}</span>
        <div className={styles.wave} aria-hidden="true">{bars.map((height, i) =>
          <i key={i} style={{height}}/>)}</div>
        {phase === 'recording'
          ? <button type="button" aria-label="Зупинити запис" title="Зупинити запис" onClick={() => finish.current?.()}><Icon name="stop"/></button>
          : <button type="button" aria-label={playing ? 'Пауза' : 'Прослухати запис'} title={playing ? 'Пауза' : 'Прослухати запис'}
              onClick={togglePlayback}><Icon name={playing ? 'pause' : 'play'}/></button>}
        <button type="button" className={styles.submit} aria-label={action} title={action}
          onClick={() => clip ? void transcribe(clip, send) : finish.current?.(send)}><Icon name="send"/></button>
      </> : <span role="status" className={styles.status}>
        {phase === 'failed' ? error : phase === 'opening' ? 'Підключаю мікрофон…' :
         phase === 'sending' ? 'Розпізнаю аудіо…' : 'Завершую запис…'}
      </span>}
    </div>
    {source && <audio hidden ref={player} src={source} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}/>}
    {canSubmit && <div className={styles.options}>
      <div role="group" aria-label="Куди додати текст">
        <button type="button" aria-pressed={send} onClick={() => setSend(true)}>У чат</button>
        <button type="button" aria-pressed={!send} onClick={() => setSend(false)}>У чернетку</button>
      </div>
      <span>Аудіо надійде в OpenAI лише після натискання стрілки.</span>
    </div>}
    {error && phase !== 'failed' && <div role="alert" className={styles.status}>{error}</div>}
  </div>;
}
