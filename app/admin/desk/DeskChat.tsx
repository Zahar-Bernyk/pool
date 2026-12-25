'use client';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { actionLabel, addDays, hotelNames, isHotel, isoDate, monthValid, sharingLabel, type Calendar, type Hotel } from '@/lib/ops/types';
import OpsBatch, { bookingPhoto } from '@/app/ops-forclients/ops-batch';
import { VoiceNote } from './VoiceNote';
import { ChatStarterDeck } from './ChatStarterDeck';
import { askChat, calendarApi, requestJson, requestMode, type Widget, type Answer, type Proposal } from './chat-request';
import css from './desk-chat.module.css';

type ChatProps = {
  hotel: Hotel;
  day: string;
  onCalendar: (hotel: Hotel, day: string, room?: number, create?: boolean, checkout?: string) => void;
  aiEnabled: boolean;
  historyRef?: MutableRefObject<ChatHistory | null>;
  onContextChange: (hotel: Hotel, day: string) => void;
};

const icons = {
  add: 'M12 4v16M4 12h16',
  close: 'M6 6l12 12M6 18 18 6',
  mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
  camera: 'M5 7h2l2-3h6l2 3h2q3 0 3 3v7q0 3-3 3H5q-3 0-3-3v-7q0-3 3-3Zm11 6a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  send: 'M12 20V4m-7 7 7-7 7 7',
  new: 'M13 4H6q-3 0-3 3v11q0 3 3 3h11q3 0 3-3v-7M10 14l1-4 8-8 3 3-8 8Z',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  people: 'M4 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M10 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7Zm7 1q5 3 0 6m1 4q3 1 3 5',
  photo: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM3 17l5-5 3 3 4-4 6 6M9 8h.1',
};
function Icon({name, size=20}: {name: keyof typeof icons; size?: number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" stroke="currentColor"
    fill="none" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

const date = (day: string) => day.split('-').reverse().join('.');
const range = (start: string, end: string) => start === end ? date(start) : date(start) + ' → ' + date(end);
const titles = { availability:'Вільні номери', bookings:'Бронювання', arrivals:'Заїзди', departures:'Виїзди', movements:'Заїзди й виїзди' };

function RoomResults({widget, onCalendar, expanded, toggle}: {
  widget: Widget; onCalendar: ChatProps['onCalendar']; expanded: boolean; toggle: () => void;
}) {
  const {hotel, kind, start, end, items, total} = widget;
  const free = kind === 'availability';
  const dates = range(start, free ? end : addDays(end,-1));
  return <section className={css.card} aria-label={titles[kind]}>
    <div className={css.cardTitle}>
      <strong>{titles[kind]} <span>{total}</span></strong>
      <small>{hotelNames[hotel]} · {dates}</small>
    </div>
    {!items.length && <p>{free ? 'На ці дати немає вільних номерів за запитом.' : 'За цим запитом записів немає.'}</p>}
    {!!items.length && <div className={css.roomList} data-free={free}>
      {(expanded ? items : items.slice(0, 4)).map((item, i) => {
        const departure = item.kind === 'departure';
        const label = departure ? 'Виїзд' : item.kind === 'arrival' ? 'Заїзд' : '';
        // The checkout date may already show a different guest.
        const night = departure ? addDays(item.checkOut, -1) : item.checkIn < start ? start : item.checkIn;
        const capacity = 'До ' + item.capacity + (item.capacity === 1 ? ' особи' : ' осіб');
        return <button key={i} className={css.room} data-kind={item.kind}
          aria-label={free ? 'Створити бронювання · ' + item.label + ' · ' + dates + ' · ' + item.layout + ' · ' + capacity : undefined}
          onClick={() => free ? onCalendar(hotel, start, item.room, true, end) : onCalendar(hotel, night, item.room)}>
          <span><strong>{item.label}</strong>
            <small>{free ? item.layout : item.external ? 'Онлайн-бронювання' : item.guests.join(' · ')}</small>
          </span>
          <span>{free ? capacity :
            label ? label + ' · ' + date(departure ? item.checkOut : item.checkIn) : range(item.checkIn, item.checkOut)}</span>
          <Icon name={free ? "add" : "next"} size={free ? 18 : 15}/>
        </button>;
      })}
    </div>}
    <div className={css.actions}>
      {items.length > 4 && <button aria-expanded={expanded} onClick={toggle}>
        {expanded ? 'Згорнути' : 'Ще ' + (items.length - 4)}
      </button>}
      <button onClick={() => onCalendar(hotel, start)}>Відкрити шахматку</button>
    </div>
    {total > items.length && <small>Показано перші {items.length} записів. Звузьте період для детального пошуку.</small>}
  </section>;
}

function Preview({proposal}: {proposal: Proposal}) {
  const {change, review} = proposal;
  return <>
    <strong>{actionLabel[change.action]}</strong>
    <span>{review.roomName} · {range(review.checkIn, review.checkOut)}</span>
    {!!review.guests?.length && <span>{review.guests.join(' · ')}</span>}
    {change.sharing && <small>{sharingLabel[change.sharing]}</small>}
    {change.note && <p>{change.note}</p>}
    {change.reopen && <strong>Закриті дати в цьому періоді буде відкрито.</strong>}
  </>;
}

type Turn = Answer & { id: string; prompt: string; day: string; outcome?: string };
type Busy = 'photo' | 'ask' | 'save' | 'plan';

export type ChatHistory = { hotel: Hotel; journal: boolean; turns: Turn[]; text: string; group: boolean; scrollTop?: number; expandedRooms?: string[] };

export function DeskChat(props: ChatProps) {
  return <Conversation key={props.hotel} {...props}/>;
}

function Conversation({hotel, day, onCalendar, onContextChange, aiEnabled, historyRef}: ChatProps) {
  const initial = historyRef?.current?.hotel === hotel ? historyRef.current : null;
  const [journal, setJournal] = useState(initial?.journal ?? false);
  const [turns, setTurns] = useState<Turn[]>(initial?.turns ?? []);
  // Restore the same list height before applying the saved scroll position.
  const [expandedRooms, setExpandedRooms] = useState<string[]>(initial?.expandedRooms ?? []);
  const [starter, setStarter] = useState(0);
  const [text, setText] = useState(initial?.text ?? '');
  const [photo, setPhoto] = useState('');
  const [group, setGroup] = useState(initial?.group ?? false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState('');
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  const section = useRef<HTMLElement>(null);
  const restoreScroll = useRef(initial?.scrollTop);
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const last = turns.at(-1);
  const draft = last && !last.outcome && (last.proposal || last.plan) ? last : undefined;
  const locked = !!busy || recording || !!draft;
  const welcome = !turns.length && busy !== 'ask' && !recording && !photo && !group;
  const showStarter = welcome && !text.trim();
  const mode = requestMode(text.trim(), journal, !!photo, group);
  const tooLong = text.trim().length > mode.limit;

  // Return from a room without losing the conversation. No audio, images or
  // guest data go to localStorage, URLs or browser history.
  useEffect(() => {
    if (historyRef) historyRef.current = { hotel, journal, turns, text, group, expandedRooms,
      scrollTop: turns.length ? (restoreScroll.current ?? thread.current?.scrollTop) : undefined };
  }, [historyRef, hotel, journal, turns, text, group, expandedRooms]);

  useEffect(() => {
    const hide = () => { if (document.hidden) setRecording(false); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); pending.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) setMenuOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menu.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [menuOpen]);

  useEffect(() => {
    const field = input.current;
    if (field && !window.CSS?.supports('field-sizing', 'content')) {
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
    }
  }, [text, recording, draft]);

  // Some mobile browsers resize only visualViewport when the keyboard opens.
  // Shrink the pane itself so the composer stays visible without jumping to a newer message.
  useEffect(() => {
    const pane = section.current;
    const viewport = window.visualViewport;
    if (!pane || !viewport) return;
    const fit = () => {
      if (viewport.scale !== 1 || document.documentElement.clientHeight - viewport.height < 110) {
        pane.style.removeProperty('--chat-visible');
        return;
      }
      const room = viewport.height + viewport.offsetTop - pane.getBoundingClientRect().top;
      pane.style.setProperty('--chat-visible', Math.max(192, Math.floor(room)) + 'px');
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, [aiEnabled]);

  const waiting = busy === 'ask';
  useEffect(() => {
    const box = thread.current;
    const end = box?.lastElementChild;
    if (!box || !end) return;
    if (restoreScroll.current !== undefined) {
      box.scrollTop = restoreScroll.current;
      restoreScroll.current = undefined;
    } else if (turns.length || waiting) {
      box.scrollTop = Math.min(box.scrollHeight, box.scrollTop + end.getBoundingClientRect().top - box.getBoundingClientRect().top - 12);
    }
  }, [turns, waiting]);

  function reset() {
    if (locked || ((text || photo) && !window.confirm('Прибрати ненадіслане повідомлення?'))) return false;
    if (historyRef) historyRef.current = null;
    setExpandedRooms([]); setStarter(value => value + 1);
    setTurns([]); setText(''); setError(''); setPhoto(''); setGroup(false); setMenuOpen(false);
    return true;
  }

  async function run(phase: Busy, work: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setMenuOpen(false); setBusy(phase); setError('');
    const timer = window.setTimeout(() => controller.abort(), 55000);
    try {
      await work(controller.signal);
    } catch (e) {
      const fallback = phase === 'save'
        ? 'Не вдалося підтвердити збереження. Повторіть цю дію або перевірте шахматку.'
        : 'Не вдалося виконати запит. Спробуйте ще раз.';
      setError(e instanceof Error && !(e instanceof TypeError) && !(e instanceof DOMException) ? e.message : fallback);
    } finally {
      window.clearTimeout(timer);
      pending.current = null;
      setBusy(null);
    }
  }

  function send(raw: string) {
    const prompt = raw.trim();
    const {min, limit} = requestMode(prompt, journal, !!photo, group);
    if (!aiEnabled || busy || draft || prompt.length < min || prompt.length > limit) return;
    setText(raw);
    void run('ask', async signal => {
      const answer = await askChat({hotel, day, journal, prompt, group, photo, signal, previous: last?.day === day ? last.previous : undefined});
      if (signal.aborted) return;
      const sent = [photo && 'Фото списку', prompt].filter(Boolean).join('\n');
      setTurns(old => [...old, { ...answer, id: crypto.randomUUID(), prompt: sent, day }]);
      setText(''); setPhoto(''); setGroup(false);
    });
  }

  function attach(file?: File) {
    if (!file || locked || journal) return;
    void run('photo', async signal => {
      const image = await bookingPhoto(file);
      if (!signal.aborted) setPhoto(image);
    });
  }

  function resolve(outcome: string) {
    setCalendar(null); setError('');
    setTurns(old => old.map(turn => turn === draft ? {...turn, outcome} : turn));
  }

  function reviewPlan() {
    if (!draft?.plan) return;
    void run('plan', async signal => {
      const data = await requestJson<Calendar>(calendarApi + '?hotel=' + hotel + '&month=' + draft.day.slice(0,7), signal);
      if (!signal.aborted) setCalendar(data);
    });
  }

  function save() {
    if (!draft?.proposal || !aiEnabled) return;
    const {proposal} = draft;
    // Keep the same id for retries if the server committed before a connection loss.
    void run('save', async signal => {
      const result = await requestJson<{result: unknown}>(calendarApi, signal,
        {hotel, requestId: draft.id, change: proposal.change});
      if (!('result' in result)) throw new Error('Перевірте збереження в шахматці.');
      window.dispatchEvent(new Event('pm:refresh'));
      resolve('Зміну збережено');
    });
  }

  if (!aiEnabled) return <section className={css.chat}>
    <div className={css.empty}>
      <h2>AI-чат недоступний</h2>
      <p>Потрібен доступ до редагування та підключений AI.</p>
      <button className={css.pill} onClick={() => onCalendar(hotel, day)}>Відкрити шахматку</button>
    </div>
  </section>;

  return <section ref={section} className={css.chat} aria-label="Помічник адміністратора">
    <header className={css.toolbar}>
      <div className={css.scope}>
        <select value={journal ? 'journal' : hotel} disabled={locked} aria-label="Готель або журнал" onChange={e => {
          const target = e.target.value;
          if (!reset()) return;
          setJournal(target === 'journal');
          if (isHotel(target)) onContextChange(target, day);
        }}>
          <option value="manor">{hotelNames.manor}</option>
          <option value="opal">{hotelNames.opal}</option>
          <option value="journal">Зведення журналу</option>
        </select>
        <Icon name="down" size={14} />
      </div>
      {!journal && !showStarter && <label className={css.selectedDay} title={date(day)}>
        <span aria-hidden="true">{Number(day.slice(-2))}</span>
        <input aria-label="Обрана дата" type="date" min="2020-01-01" max="2099-12-31" disabled={locked}
          value={day} onChange={e => {
            const value = e.target.value;
            if (isoDate(value) && monthValid(value.slice(0,7))) onContextChange(hotel, value);
          }}/>
      </label>}
      <button className={css.circle} aria-label="Новий чат" title="Новий чат" disabled={locked} onClick={reset}><Icon name="new"/></button>
    </header>
    <div className={css.thread} ref={thread} role="log" aria-label="Повідомлення" onScroll={event => {
      if (turns.length && historyRef?.current?.hotel === hotel) historyRef.current.scrollTop = event.currentTarget.scrollTop;
    }}>
      {welcome && <ChatStarterDeck key={(journal ? 'journal' : hotel) + starter} day={day} journal={journal} disabled={locked} composing={!showStarter}
        onDayChange={value => onContextChange(hotel, value)} onAsk={send}/>}
      {!turns.length && busy !== 'ask' && !recording && (photo || group) && <div className={css.empty}>
        <span className={css.importMark}><Icon name={photo ? 'photo' : 'people'} size={27}/></span>
        <h2>Групове бронювання</h2>
        <p>Вкажіть гостей і дати проживання. Перед збереженням можна перевірити й змінити розселення.</p>
      </div>}
      {turns.map(turn => <article key={turn.id} className={css.turn}>
        <p className={css.bubble}>{turn.prompt}</p>
        {turn.widget ? <RoomResults widget={turn.widget} onCalendar={onCalendar}
          expanded={expandedRooms.includes(turn.id)}
          toggle={() => setExpandedRooms(ids => ids.includes(turn.id) ? ids.filter(id => id !== turn.id) : [...ids, turn.id])}/> :
          <p className={css.reply}>{turn.message}</p>}
        {(turn.proposal || turn.plan) && <div className={css.card}>
          <small>{hotelNames[hotel]} · {turn.outcome || 'Чернетка'}</small>
          {turn.proposal && <Preview proposal={turn.proposal}/>}
          {draft === turn && <div className={css.actions}>
            <button disabled={!!busy} onClick={() => resolve('Відхилено')}>Відхилити</button>
            {turn.proposal ? <button disabled={!!busy} className={css.primary} onClick={save}>
              {busy === 'save' ? 'Зберігаю…' : turn.proposal.change.action === 'cancel' ? 'Підтвердити скасування' : 'Підтвердити зміни'}
            </button> : <button disabled={!!busy} className={css.primary} onClick={reviewPlan}>
              {busy === 'plan' ? 'Завантажую…' : 'Перевірити план'}
            </button>}
          </div>}
          {turn.outcome && turn.outcome !== 'Відхилено' && <div className={css.actions}>
            <button onClick={() => onCalendar(hotel, turn.proposal?.review.checkIn || turn.day, turn.proposal?.change.room)}>Відкрити шахматку</button>
          </div>}
        </div>}
      </article>)}
      {busy === 'ask' && <p role="status" className={css.wait}>Перевіряю…</p>}
    </div>
    <footer className={css.footer}>
      {error && <p role="alert">{error}</p>}
      {draft ? <small>Зміни набудуть чинності лише після підтвердження.</small> :
        recording ? <VoiceNote onCancel={() => setRecording(false)} onResult={(transcript, submit) => {
          const value = [text.trim(), transcript.trim()].filter(Boolean).join(' ');
          setRecording(false);
          setText(value);
          if (submit) send(value);
        }}/> : <>
          {(photo || group || busy === 'photo') && <div className={css.attachment}>
            {photo && <img alt="Список для розпізнавання" src={photo}/>}
            {busy === 'photo' ? 'Готую фото…' : 'Групове бронювання'}
            <button disabled={!!busy} className={css.circle} aria-label="Прибрати список" onClick={() => {setPhoto(''); setGroup(false);}}>
              <Icon name="close" size={17}/>
            </button>
          </div>}
          <form className={css.composer} onSubmit={e => {e.preventDefault(); send(text);}}>
            {!journal && <div ref={menu} className={css.add}>
              <button type="button" aria-label="Додати фото або список" aria-expanded={menuOpen} className={css.circle} disabled={locked}
                onClick={() => setMenuOpen(v => !v)}><Icon name={menuOpen ? 'close' : 'add'} size={24}/></button>
              {menuOpen && <div className={css.popover}>
                <button type="button" onClick={() => {setMenuOpen(false); picker.current?.click();}}><Icon name="photo"/>Вибрати фото</button>
                <button type="button" onClick={() => {setMenuOpen(false); setGroup(true); input.current?.focus();}}><Icon name="people"/>Список гостей</button>
              </div>}
              <input ref={picker} type="file" accept="image/*" hidden onChange={e => {attach(e.target.files?.[0]); e.target.value = '';}}/>
            </div>}
            <textarea aria-label="Повідомлення" aria-keyshortcuts="Control+Enter Meta+Enter" rows={1} readOnly={locked} aria-busy={locked} value={text} onChange={e => setText(e.target.value)}
              placeholder={journal ? 'Про журнал…' : photo ? 'Уточнення…' : group ? 'Список гостей' : 'Запитайте…'}
              onKeyDown={e => {
                if (locked || e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                if (e.ctrlKey || e.metaKey || (!group && !photo && window.matchMedia('(pointer:fine)').matches)) {
                  e.preventDefault(); send(text);
                }
              }}
              onPaste={e => {
                const file = e.clipboardData.files[0];
                if (!journal && file?.type.startsWith('image/')) {e.preventDefault(); attach(file);}
              }}/>
            {!journal && !photo && !text && <label className={css.circle} title="Камера">
              <Icon name="camera" size={22}/>
              <input type="file" accept="image/*" capture="environment" aria-label="Сфотографувати список" disabled={locked}
                onChange={e => {attach(e.target.files?.[0]); e.target.value = '';}}/>
            </label>}
            <button className={css.circle} type="button" aria-label="Голосове повідомлення" title="Голосове повідомлення" disabled={locked}
              onClick={() => {setMenuOpen(false); setError(''); setRecording(true);}}><Icon name="mic" size={22}/></button>
            {(text || photo) && <button aria-label="Надіслати" className={css.send} title="Надіслати (Ctrl/⌘ + Enter)" disabled={locked || tooLong || text.trim().length < mode.min}>
              <Icon name="send" size={21}/>
            </button>}
          </form>
          {tooLong ? <small role="alert">Забагато тексту. Скоротіть до {mode.limit} символів або поділіть на частини.</small> :
            <small>{photo ? 'Надсилайте лише список гостей без документів і платіжних даних.' :
              journal ? 'Зведення містить лише загальні показники.' : 'Зміни лише після підтвердження.'}</small>}
        </>}
    </footer>
    {calendar && draft?.plan && <div className={css.batch}>
      <OpsBatch draft={draft.plan} hotel={hotel} day={draft.day} data={calendar} api={calendarApi}
        onClose={() => setCalendar(null)} onSaved={count => {
          window.dispatchEvent(new Event('pm:refresh'));
          resolve('Збережено змін · ' + count);
        }} />
    </div>}
  </section>;
}
