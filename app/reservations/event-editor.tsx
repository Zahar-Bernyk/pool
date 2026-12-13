'use client';

import { useState } from 'react';
import { EVENT_TYPES, VENUES } from '@/lib/events/filter';
import { todayKyiv } from '@/lib/ops/types';
import { Dialog } from './journal-dialog';
import css from './journal.module.css';

type Props = {
  initialType?: string;
  initialVenue?: string;
  onClose: () => void;
  onDone: (id: string) => void;
};

export function EventEditor({ initialType = '', initialVenue = '', onClose, onDone }: Props) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [start, setStart] = useState(todayKyiv);
  const [end, setEnd] = useState('');
  const [multiDay, setMultiDay] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState('');

  async function save(form: HTMLFormElement, confirmation?: string) {
    if (busy) return;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError('');
    setReview('');
    try {
      const response = await fetch('/api/reservations/events', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, requestId, review: confirmation }),
      });
      const data = await response.json();
      if (!response.ok || !data.id) {
        if (response.status === 409 && data.review) setReview(data.review);
        setError(data.error || 'Не вдалося зберегти подію.');
        setBusy(false);
        return;
      }
      onDone(data.id);
    } catch {
      setError('Зв’язок перервався. Повторіть збереження в цій формі.');
      setBusy(false);
    }
  }

  return <Dialog title="Нова подія" onClose={() => { if (!busy) onClose(); }}>
    <form className={css.form} aria-busy={busy}
      onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}
      onChange={() => { setError(''); setReview(''); }}>
      <fieldset disabled={busy} className={css.form} style={{border: 0, margin: 0, padding: 0, minWidth: 0}}>
        <div className={css.two}>
          <label>Подія<select name="event_type" required defaultValue={Object.hasOwn(EVENT_TYPES, initialType) ? initialType : 'banquet'}>
            {Object.entries(EVENT_TYPES).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select></label>
          <label>Місце<select name="venue" required defaultValue={VENUES.includes(initialVenue) ? initialVenue : ''}>
            <option value="" disabled>Оберіть місце</option>
            {VENUES.map(venue => <option key={venue}>{venue}</option>)}
          </select></label>
        </div>
        <div className={css.two}>
          <label>{multiDay ? 'Початок' : 'Дата події'}<input type="date" name="event_date" required value={start}
            onChange={e => { setStart(e.target.value); if (end < e.target.value) setEnd(''); }}/></label>
          <label>Статус<select name="status" defaultValue="tentative">
            <option value="tentative">Попередньо</option><option value="confirmed">Підтверджено</option>
          </select></label>
        </div>
        {multiDay && <label>Останній день включно<input required type="date" name="end_date" min={start}
          value={end} onChange={e => setEnd(e.target.value)}/></label>}
        <button className={css.ghost} type="button" aria-expanded={multiDay} onClick={() => { setReview(''); setError(''); setMultiDay(!multiDay); }}>
          {multiDay ? 'Залишити один день' : 'Додати дату завершення'}
        </button>
        <div className={css.two}>
          <label>Клієнт<input name="client_name" maxLength={160} placeholder="Ім’я або компанія" autoComplete="off"/></label>
          <label>Телефон<input name="phone" type="tel" maxLength={50} autoComplete="off"/></label>
        </div>
        <details onInvalidCapture={e => { e.currentTarget.open = true; }}>
          <summary style={{ cursor: 'pointer', fontSize: 15, paddingBlock: 8 }}>Гості, вартість, пошта й примітка</summary>
          <div className={css.form}>
            <div className={css.two}>
              <label>Кількість гостей<input name="guests_count" inputMode="numeric" type="number" min="1" max="99999"/></label>
              <label>Вартість у гривнях<input name="price_total" inputMode="numeric" type="number" min="0" max="999999999"/></label>
            </div>
            <label>Пошта<input name="email" type="email" maxLength={254} autoComplete="off"/></label>
            <label>Примітка<textarea name="notes" rows={3} maxLength={2000}/></label>
          </div>
        </details>
        {error && <p className={css.error} role="alert">{error}</p>}
        <div className={css.actions}>
          <button type="button" className={css.ghost} onClick={onClose} disabled={busy}>Скасувати</button>
          {review ? <button className={css.primary} type="button" onClick={e => {
            const form = e.currentTarget.form;
            if (form?.reportValidity()) void save(form, review);
          }}>Час узгоджено, зберегти</button> :
            <button className={css.primary} type="submit" disabled={busy}>{busy ? 'Зберігаємо…' : 'Зберегти подію'}</button>}
        </div>
      </fieldset>
    </form>
  </Dialog>;
}
