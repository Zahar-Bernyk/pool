'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './legacy.module.css';
import PoolMap from '@/components/PoolMap';
import Toast, { useToast } from '@/components/Toast';
import Closures, { type Closure } from '@/components/Closures';
import Scanner from '@/components/Scanner';
import { calcTotal } from '@/lib/pricing';
import { fmtDate, MONTHS_FULL } from '@/lib/dates';
import { addDays, todayKyiv } from '@/lib/ops/types';
import type { Booking, Session, RoomBooking } from '@/lib/types';
import { categoryById, ALL_ROOMS, ROOM_TO_CATEGORY } from '@/lib/rooms';
import { TOTAL_SPOTS } from '@/lib/spots';
import * as ui from '@/lib/ui';

// Keep the shared public-site components untouched. The desk uses its own theme.
const ghostBtn = { ...ui.ghostBtn, color: 'var(--ink)', border: '1px solid var(--line)', background: 'var(--surface)', borderRadius: 12, letterSpacing: 0, fontFamily: 'inherit' };
const ghostBtnFull = { ...ghostBtn, width: '100%', marginTop: 10 };
const primaryBtnFull = { ...ghostBtnFull, color: 'var(--paper)', background: 'var(--ink)', borderColor: 'var(--ink)', marginTop: 0 };
const fieldStyle = { ...ui.fieldStyle, fontFamily: 'inherit', color: 'var(--ink)', background: 'var(--soft)', border: '1px solid var(--line)' };
const stepBtnSm = { ...ui.stepBtnSm, width: 34, height: 34, color: 'var(--ink)', background: 'var(--soft)', border: '1px solid var(--line)' };
const eyebrow = { ...ui.eyebrow, color: 'var(--muted)' };

type Tab = 'dashboard' | 'bookings' | 'calendar' | 'manual' | 'blocked' | 'closures' | 'logins' | 'reports' | 'scan' | 'history';

type JobApplication = {
  id: string;
  position: string;
  first_name: string;
  last_name: string;
  age: number | null;
  residence: string;
  experience: string;
  contact: string;
  skills: string;
  resume: string | null;
  status: string;
  created_at: string;
};

// Значення вакансії (як у БД) → підпис українською.
const POSITION_LABELS: Record<string, string> = {
  cook: 'Кухар',
  waiter: 'Офіціант',
  kitchen: 'Кухонний працівник',
  bartender: 'Бармен',
  maid: 'Покоївка',
  cleaner: 'Працівник з прибирання',
};

const TABS: [Tab, string][] = [
  ['dashboard', 'Огляд'],
  ['bookings', 'Бронювання'],
  ['calendar', 'Календар'],
  ['scan', 'Сканер'],
  ['manual', 'Ручне бронювання'],
  ['history', 'Архів'],
  ['blocked', 'Блокування'],
  ['closures', 'Закриття днів'],
  ['logins', 'Журнал входів'],
  ['reports', 'Звіти'],
];

type HotelTab = 'overview' | 'bookings' | 'calendar' | 'closures' | 'reports' | 'history';
const HOTEL_TABS: [HotelTab, string][] = [
  ['overview', 'Огляд'],
  ['bookings', 'Бронювання'],
  ['calendar', 'Календар'],
  ['closures', 'Закриття номерів'],
  ['history', 'Архів'],
  ['reports', 'Звіти'],
];

function SectionTabs<T extends string>({ tabs, value, onChange }: {
  tabs: [T, string][];
  value: T;
  onChange: (tab: T) => void;
}) {
  const extra = tabs.slice(3);
  const selected = extra.find(([id]) => id === value);
  return (
    <nav className={styles.tabs} aria-label="Вкладки розділу">
      {tabs.map(([id, title]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
          {title}
        </button>
      ))}
      <label className={styles.more} data-active={!!selected}>
        <span>{selected?.[1] ?? 'Ще'}</span>
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none">
          <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <select aria-label="Інші вкладки розділу" value={selected?.[0] ?? ''} onChange={event => {
          const tab = extra.find(([id]) => id === event.target.value);
          if (tab) onChange(tab[0]);
        }}>
          <option value="" disabled>Ще</option>
          {extra.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
      </label>
    </nav>
  );
}

async function readDesk<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error('Не вдалося отримати дані');
  return response.json();
}

interface LoginEntry {
  id: string;
  name: string;
  logged_in_at: string;
}

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];

function sumAmount(list: Booking[]): number {
  return list.reduce((a, b) => a + (b.amount || 0), 0);
}

const staffDate = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'medium', timeStyle: 'short' });
function fmtDateTime(iso: string) {
  return staffDate.format(new Date(iso));
}

export default function AdminDashboard({ section }: {
  email: string;
  section: 'pool' | 'hotel' | 'vacancies';
}) {
  const { message, show } = useToast();

  const [tab, setTab] = useState<Tab>('dashboard');
  const [applications, setApplications] = useState<JobApplication[]>([]);
  const [reportsUnlocked, setReportsUnlocked] = useState(false);
  const [bookFilter, setBookFilter] = useState<'today' | 'upcoming' | 'all'>('upcoming');
  const [bookSearch, setBookSearch] = useState('');
  const [histSearch, setHistSearch] = useState('');
  const [detailBooking, setDetailBooking] = useState<Booking | null>(null);
  const [detailDay, setDetailDay] = useState<string | null>(null);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedDays, setSelectedDays] = useState<string[]>([]);
  const [dayAction, setDayAction] = useState<string | null>(null);
  const [savingClosure, setSavingClosure] = useState(false);
  const [bookingsOpen, setBookingsOpen] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [switchingOpen, setSwitchingOpen] = useState(false);
  const [roomBookings, setRoomBookings] = useState<RoomBooking[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [blocked, setBlocked] = useState<number[]>([]);
  const [blockBusy, setBlockBusy] = useState(false);
  const [logins, setLogins] = useState<LoginEntry[] | null>(null);
  const [logError, setLogError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [monthOffset, setMonthOffset] = useState(0);

  // Ручне бронювання
  const [mName, setMName] = useState('');
  const [mPhone, setMPhone] = useState('');
  const [mPaid, setMPaid] = useState(true);
  const [mDate, setMDate] = useState(todayKyiv);
  const mSession: Session = 'day'; // ручне бронювання тільки на денний абонемент
  const [mAdults, setMAdults] = useState(1);
  const [mChildren, setMChildren] = useState(0);
  const [mSpots, setMSpots] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Refresh both lists to retain the cross-section arrival alert. Only fetch
  // applicant data in Vacancies, and pool-specific controls in Pool.
  const reloadLive = useCallback(async () => {
    if (section === 'vacancies') return;
    // An outage in the other department should not hide active bookings here.
    const [pool, hotel] = await Promise.all([
      readDesk<{ bookings: Booking[] }>('/api/bookings').catch(() => null),
      readDesk<{ bookings: RoomBooking[] }>('/api/rooms/bookings').catch(() => null),
    ]);
    if (Array.isArray(pool?.bookings)) setBookings(pool.bookings);
    if (Array.isArray(hotel?.bookings)) setRoomBookings(hotel.bookings);
    if (!Array.isArray(section === 'pool' ? pool?.bookings : hotel?.bookings)) throw new Error('Не вдалося оновити бронювання');
  }, [section]);

  const reload = useCallback(async () => {
    try {
      if (section === 'vacancies') {
        const data = await readDesk<{ applications: JobApplication[] }>('/api/vacancies');
        setApplications(data.applications || []);
      } else {
        const [, status, pool] = await Promise.all([
          reloadLive(),
          readDesk<{ open: boolean }>('/api/booking-status').catch(() => null),
          section === 'pool' ? Promise.all([
            readDesk<{ blocked: number[] }>('/api/blocked'),
            readDesk<{ closures: Closure[] }>('/api/closures'),
          ]) : null,
        ]);
        setBookingsOpen(typeof status?.open === 'boolean' ? status.open : null);
        if (pool) {
          setBlocked(pool[0].blocked || []);
          setClosures(pool[1].closures || []);
        }
      }
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [section, reloadLive]);

  useEffect(() => {
    reload();
  }, [reload]);

  const loadLogins = useCallback(async () => {
    setLogError(false);
    try {
      const data = await readDesk<{ log: LoginEntry[] }>('/api/login-log');
      setLogins(data.log || []);
    } catch {
      setLogError(true);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'logins') return;
    void loadLogins();
    const refresh = () => { if (document.visibilityState === 'visible') void loadLogins(); };
    const timer = setInterval(refresh, 15 * 60 * 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tab, loadLogins]);

  // Скільки бронювань бачили минулого разу — щоб помітити нові
  const seenRef = useRef<{ pool: number; room: number } | null>(null);
  useEffect(() => {
    if (loading) return;
    const now = { pool: bookings.length, room: roomBookings.length };
    const prev = seenRef.current;
    if (prev) {
      const dp = now.pool - prev.pool;
      const dr = now.room - prev.room;
      if (dp > 0 || dr > 0) {
        const parts: string[] = [];
        if (dp > 0) parts.push(`басейн: ${dp}`);
        if (dr > 0) parts.push(`готель: ${dr}`);
        show(`Нові бронювання · ${parts.join(', ')}`);
        try {
          // короткий звуковий сигнал, щоб помітити навіть не дивлячись на екран
          const Ctx = (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
          const ctx = new Ctx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.frequency.value = 880;
          gain.gain.value = 0.05;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          setTimeout(() => {
            osc.stop();
            ctx.close();
          }, 160);
        } catch {
          /* звук не критичний */
        }
      }
    }
    seenRef.current = now;
  }, [bookings.length, roomBookings.length, loading, show]);

  useEffect(() => {
    let live: ReturnType<typeof setInterval> | null = null;
    let full: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (live || full) return;
      live = setInterval(() => reloadLive().catch(() => show('Не вдалося оновити бронювання.')), 60 * 1000);       // броні · щохвилини
      full = setInterval(() => reload(), 15 * 60 * 1000);      // решта · раз на 15 хв
    };

    const stop = () => {
      if (live) clearInterval(live);
      if (full) clearInterval(full);
      live = null;
      full = null;
    };

    // Коли вкладку згорнули або перемкнули — зупиняємо опитування зовсім.
    // Панель, забута відкритою на ніч, більше не звертається до сервера.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        reload();   // одразу підтягуємо все, що пропустили
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reload, reloadLive, show]);

  // Свіжий стан блокувань щоразу при відкритті вкладки «Блокування»
  // (щоб база й адмінка були синхронні перед кліками).
  useEffect(() => {
    if (tab !== 'blocked') return;
    fetch('/api/blocked', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (Array.isArray(j?.blocked)) setBlocked(j.blocked.slice().sort((a: number, b: number) => a - b));
      })
      .catch(() => {});
  }, [tab]);

  const today = todayKyiv();
  const active = useMemo(() => bookings.filter((b) => b.status === 'active'), [bookings]);

  // Пошук за імʼям, прізвищем, кодом або телефоном
  const matches = (b: Booking, q: string) => {
    const s = q.trim().toLowerCase();
    if (!s) return true;
    return (
      (b.name || '').toLowerCase().includes(s) ||
      (b.code || '').toLowerCase().includes(s) ||
      (b.phone || '').replace(/\D/g, '').includes(s.replace(/\D/g, '') || '\u0000')
    );
  };

  // Актуальні (сьогодні й далі) та історія (минулі дати)
  const upcoming = useMemo(() => bookings.filter((b) => b.date >= today).sort((a, b) => a.date.localeCompare(b.date)), [bookings, today]);
  const history = useMemo(
    () => bookings.filter((b) => b.date < today).sort((a, b) => (a.date < b.date ? 1 : -1)),
    [bookings, today],
  );

  const visibleBookings = useMemo(() => {
    const base =
      bookFilter === 'today'
        ? bookings.filter((b) => b.date === today)
        : bookFilter === 'upcoming'
        ? upcoming
        : bookings;
    return base.filter((b) => matches(b, bookSearch));
  }, [bookings, upcoming, bookFilter, bookSearch, today]);

  const visibleHistory = useMemo(() => history.filter((b) => matches(b, histSearch)), [history, histSearch]);

  // ── Статистика ────────────────────────────────────────────────────────
  const todayB = active.filter((b) => b.date === today);
  const revToday = sumAmount(todayB);
  const occupied = new Set<number>();
  todayB.forEach((b) => b.spots.forEach((s) => occupied.add(s)));

  const statCards = [
    {
      label: 'Бронювань сьогодні',
      value: String(todayB.length),
      sub: `${todayB.reduce((a, b) => a + b.adults + b.children, 0)} гостей`,
      subColor: 'var(--muted)',
    },
    { label: 'Дохід сьогодні', value: `${revToday} ₴`, sub: 'активні', subColor: 'var(--bookedText)' },
    { label: 'Зайнятість', value: `${occupied.size}/${TOTAL_SPOTS}`, sub: 'шезлонгів сьогодні', subColor: 'var(--muted)' },
  ];

  // ── Дохід за 7 днів ───────────────────────────────────────────────────
  const days7 = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(today, -i);
    const r = sumAmount(active.filter((b) => b.date === ds));
    days7.push({ ds, r });
  }
  const maxR = Math.max(1, ...days7.map((d) => d.r));

  const recent = active.slice(0, 5);

  // ── Доступність для ручного бронювання (рахуємо локально) ─────────────
  const mBooked = useMemo(
    () =>
      active
        .filter((b) => b.date === mDate && b.session === mSession)
        .flatMap((b) => b.spots),
    [active, mDate, mSession]
  );
  const mTotal = calcTotal(mSession, mDate, mAdults, mChildren);

  const adjM = (
    setter: (fn: (v: number) => number) => void,
    delta: number,
    min: number,
    max: number,
    trimSpots = false
  ) => {
    setter((v) => {
      const next = Math.max(min, Math.min(max, v + delta));
      if (trimSpots) setMSpots((sp) => (next < sp.length ? sp.slice(0, next) : sp));
      return next;
    });
  };

  const mSpotClick = (id: number) => {
    setMSpots((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      if (cur.length >= mAdults) {
        show('Спочатку збільшіть кількість дорослих або зніміть інше місце');
        return cur;
      }
      return [...cur, id];
    });
  };

  const manualSubmit = async () => {
    if (submitting) return;
    if (!mName.trim()) return show('Вкажіть імʼя гостя');
    if (mSpots.length !== mAdults) return show(`Оберіть ${mAdults} шезлонг(и)`);
    setSubmitting(true);
    try {
      const r = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: mName,
          phone: mPhone,
          paid: mPaid,
          date: mDate,
          session: mSession,
          adults: mAdults,
          children: mChildren,
          kids110: 0,
          spots: mSpots,
        }),
      });
      const j = await r.json();
      if (!r.ok) {
        if (j.error === 'SPOTS_TAKEN') show(`Місця ${(j.spots || []).join(', ')} вже зайняті.`);
        else show(j.message || 'Не вдалося створити бронювання.');
        setSubmitting(false);
        return;
      }
      await reload();
      setMName('');
      setMPhone('');
      setMSpots([]);
      setMAdults(1);
      setMChildren(0);
      setBookSearch('');
      setBookFilter('upcoming');
      setTab('bookings');
      show(`Бронювання ${j.booking.code} створено`);
    } catch {
      show('Помилка мережі.');
    } finally {
      setSubmitting(false);
    }
  };

  // Яке закриття покриває цю дату (з урахуванням фільтра днів тижня)
  const closureFor = useCallback(
    (ds: string): Closure | null => {
      if (!ds) return null;
      const dow = new Date(`${ds}T00:00:00`).getDay();
      return (
        closures.find(
          (c) =>
            ds >= c.start_date &&
            ds <= c.end_date &&
            (!c.weekdays || c.weekdays.length === 0 || c.weekdays.includes(dow)),
        ) || null
      );
    },
    [closures],
  );

  // Закрити один або кілька днів
  const closeDays = async (days: string[]) => {
    if (days.length === 0) return;
    setSavingClosure(true);
    try {
      for (const d of days) {
        const r = await fetch('/api/closures', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ start_date: d, end_date: d, note: null }),
        });
        if (!r.ok) throw new Error();
      }
      show(days.length === 1 ? 'День закрито' : `Закрито днів: ${days.length}`);
      setSelectedDays([]);
      setMultiSelect(false);
      setDayAction(null);
      reload();
    } catch {
      show('Не вдалося закрити день.');
    } finally {
      setSavingClosure(false);
    }
  };

  // Знову відкрити день (видаляє закриття, що його покриває)
  const reopenDay = async (ds: string) => {
    const c = closureFor(ds);
    if (!c) return;
    const span = c.start_date !== c.end_date;
    if (span && !window.confirm('Цей день входить у період закриття. Видалити весь період?')) return;
    setSavingClosure(true);
    try {
      const r = await fetch(`/api/closures?id=${c.id}`, { method: 'DELETE' });
      if (!r.ok) throw new Error();
      show('День відкрито');
      setDayAction(null);
      reload();
    } catch {
      show('Не вдалося відкрити день.');
    } finally {
      setSavingClosure(false);
    }
  };

  const cancelBooking = async (id: string) => {
    setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, status: 'cancelled' } : b)));
    try {
      const r = await fetch(`/api/bookings/${id}/cancel`, { method: 'POST' });
      if (!r.ok) throw new Error();
      show('Бронювання скасовано');
    } catch {
      show('Не вдалося скасувати. Оновлюю…');
      reload();
    }
  };

  // ── Блокування місць (миттєве; надсилаємо ПОВНИЙ набір для точної синхронізації) ──
  const toggleBlock = async (spot: number) => {
    if (blockBusy) return;
    const wasBlocked = blocked.includes(spot);
    const next = (wasBlocked ? blocked.filter((x) => x !== spot) : [...blocked, spot]).sort((a, b) => a - b);
    const prevBlocked = blocked;
    setBlocked(next); // оптимістично
    setBlockBusy(true);
    try {
      const r = await fetch('/api/blocked', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set', spots: next }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setBlocked(prevBlocked); // відкат
        show(j?.error ? `Помилка: ${j.error}` : 'Не вдалося зберегти. Спробуйте ще раз.');
      } else {
        if (Array.isArray(j?.blocked)) setBlocked(j.blocked.slice().sort((a: number, b: number) => a - b));
        show(wasBlocked ? `Місце ${spot} розблоковано` : `Місце ${spot} заблоковано`);
      }
    } catch {
      setBlocked(prevBlocked);
      show('Помилка мережі. Спробуйте ще раз.');
    } finally {
      setBlockBusy(false);
    }
  };

  const clearBlocked = async () => {
    if (blockBusy || blocked.length === 0) return;
    const prev = blocked;
    setBlocked([]);
    setBlockBusy(true);
    try {
      const r = await fetch('/api/blocked', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      });
      if (!r.ok) {
        setBlocked(prev);
        show('Не вдалося зняти блокування.');
      } else {
        show('Усі блокування знято.');
      }
    } catch {
      setBlocked(prev);
      show('Помилка мережі.');
    } finally {
      setBlockBusy(false);
    }
  };

  // ── Календар ──────────────────────────────────────────────────────────
  const calBase = new Date(today + 'T12:00:00');
  calBase.setDate(1);
  calBase.setMonth(calBase.getMonth() + monthOffset);
  const mY = calBase.getFullYear();
  const mM = calBase.getMonth();
  const monthLabel = `${MONTHS_FULL[mM]} ${mY}`;
  const startDow = (new Date(mY, mM, 1).getDay() + 6) % 7;
  const dim = new Date(mY, mM + 1, 0).getDate();
  const calendarCells: { day: number | null; ds: string; count: number; rev: number; isToday: boolean }[] = [];
  for (let i = 0; i < startDow; i++) calendarCells.push({ day: null, ds: '', count: 0, rev: 0, isToday: false });
  for (let d = 1; d <= dim; d++) {
    const ds = `${mY}-${String(mM + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dayB = active.filter((b) => b.date === ds);
    calendarCells.push({ day: d, ds, count: dayB.length, rev: sumAmount(dayB), isToday: ds === today });
  }

  async function toggleBookings(next: boolean) {
    if (switchingOpen || bookingsOpen === null) return;
    const action = next ? 'Відновити' : 'Призупинити';
    if (!window.confirm(`${action} онлайн-бронювання басейну та готелю на всьому сайті? Наявні записи залишаться без змін.`)) return;
    setSwitchingOpen(true);
    try {
      const res = await fetch('/api/booking-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ open: next }),
      });
      if (!res.ok) throw new Error();
      setBookingsOpen(next);
      show(next ? 'Бронювання відновлено' : 'Бронювання призупинено на всьому сайті');
    } catch {
      show('Не вдалося змінити статус');
    }
    setSwitchingOpen(false);
  }

  return (
    <div className={styles.desk}>
      <div>
        {section !== 'vacancies' && (
          <div className={styles.sales}>
            <span className={styles.status} data-open={bookingsOpen}>
              <span aria-hidden="true" />
              {bookingsOpen === null ? (loading ? 'Онлайн-бронювання' : 'Статус сайту недоступний') : bookingsOpen ? 'Сайт приймає бронювання' : 'Бронювання на сайті призупинено'}
            </span>
            <button
              disabled={switchingOpen || loading || loadError}
              onClick={() => bookingsOpen === null ? reload() : toggleBookings(!bookingsOpen)}
              title="Онлайн-бронювання басейну та готелю"
            >
              {switchingOpen ? 'Зачекайте…' : bookingsOpen ? 'Призупинити' : bookingsOpen === false ? 'Відновити' : loading ? '…' : 'Оновити'}
            </button>
            <a href="/admin/live" target="pm-live" onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              if (window.open('/admin/live', 'pm-live', 'width=460,height=760,menubar=no,toolbar=no,location=no,status=no')) event.preventDefault();
            }} title="Бронювання на сьогодні в окремому вікні">
              Окреме вікно
              <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3h5v5M17 3l-8 8M8 4H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-3" />
              </svg>
            </a>
          </div>
        )}
        {section === 'pool' && <SectionTabs tabs={TABS} value={tab} onChange={setTab} />}

        {loading ? (
          <div role="status" className={styles.empty}>Завантаження…</div>
        ) : loadError ? (
          <div role="alert" className={styles.empty}>
            Не вдалося завантажити дані.
            <button onClick={reload} style={ghostBtn}>Повторити</button>
          </div>
        ) : section === 'vacancies' ? (
          <VacanciesSection applications={applications} onToast={show} onChanged={reload} />
        ) : section === 'hotel' ? (
          <HotelSection
            roomBookings={roomBookings}
            onToast={show}
            reportsUnlocked={reportsUnlocked}
            onUnlockReports={() => setReportsUnlocked(true)}
            onChanged={reload}
          />
        ) : (
          <>
            {/* ─── Огляд ─────────────────────────────────────────────── */}
            {tab === 'dashboard' && (
              <div style={{ animation: 'fadeUp .4s ease' }}>
                <div className={styles.stats}>
                  {statCards.map((c) => (
                    <div key={c.label} style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 20 }}>
                      <div style={{ ...eyebrow, letterSpacing: 1.5 }}>{c.label}</div>
                      <div style={{ fontSize: 34, fontWeight: 600, marginTop: 6 }}>{c.value}</div>
                      <div style={{ fontSize: 13, color: c.subColor, marginTop: 2 }}>{c.sub}</div>
                    </div>
                  ))}
                </div>

                <div className={styles.overview}>
                  <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 22 }}>
                    <div style={{ ...eyebrow, letterSpacing: 1.5, marginBottom: 18 }}>Дохід за останні 7 днів</div>
                    <div className={styles.chart}>
                      {days7.map((d) => {
                        const dt = new Date(d.ds + 'T00:00:00');
                        return (
                          <div key={d.ds} title={fmtDate(d.ds) + ' · ' + d.r + ' ₴'}>
                            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{d.r ? d.r : ''}</span>
                            <div
                              style={{
                                width: '100%',
                                height: Math.max(4, Math.round((d.r / maxR) * 130)),
                                background: d.r ? 'var(--ink)' : 'var(--line)',
                                borderRadius: '6px 6px 0 0',
                              }}
                            />
                            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{WEEKDAYS[(dt.getDay() + 6) % 7]}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 22 }}>
                    <div style={{ ...eyebrow, letterSpacing: 1.5, marginBottom: 14 }}>Останні бронювання</div>
                    {recent.length === 0 && <div style={{ color: 'var(--muted)', fontSize: 14 }}>Поки порожньо.</div>}
                    {recent.map((b) => (
                      <button key={b.id} className={styles.recent} onClick={() => setDetailBooking(b)}>
                        <span><strong>{b.name}</strong><small>{fmtDate(b.date)} · місць {b.spots.length}</small></span>
                        <span>{b.amount} ₴</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === 'bookings' && (
              <>
                <div className={styles.filters}>
                  <div className={styles.switcher}>
                    {([['upcoming', 'Актуальні'], ['today', 'Сьогодні'], ['all', 'Усі дати']] as const).map(([id, label]) => (
                      <button key={id} aria-pressed={bookFilter === id} onClick={() => setBookFilter(id)}>{label}</button>
                    ))}
                  </div>
                  <Search value={bookSearch} onChange={setBookSearch} />
                </div>
                <BookingRows key={bookFilter + bookSearch} list={visibleBookings} onSelect={setDetailBooking} />
              </>
            )}
            {tab === 'history' && (
              <>
                <div className={styles.filters}>
                  <Search value={histSearch} onChange={setHistSearch} />
                </div>
                <BookingRows key={'history-' + histSearch} list={visibleHistory} onSelect={setDetailBooking} />
              </>
            )}

            {/* ─── Календар ──────────────────────────────────────────── */}
            {tab === 'calendar' && (
              <div className={styles.poolCalendar}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
                  <button onClick={() => setMonthOffset((m) => m - 1)} style={ghostBtn} aria-label="Попередній місяць">
                    ‹
                  </button>
                  <div style={{ fontSize: 21, fontWeight: 600 }}>{monthLabel}</div>
                  <button onClick={() => setMonthOffset((m) => m + 1)} style={ghostBtn} aria-label="Наступний місяць">
                    ›
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                  <button
                    onClick={() => {
                      setMultiSelect((v) => !v);
                      setSelectedDays([]);
                    }}
                    style={{
                      ...ghostBtn,
                      padding: '9px 18px',
                      fontSize: 13,
                      background: multiSelect ? 'var(--ink)' : 'var(--surface)',
                      color: multiSelect ? 'var(--paper)' : 'var(--ink)',
                      borderColor: multiSelect ? 'var(--ink)' : 'var(--line)',
                    }}
                  >
                    {multiSelect ? 'Вийти з вибору' : 'Обрати кілька днів'}
                  </button>

                  {multiSelect && (
                    <>
                      <span style={{ fontSize: 13, color: 'var(--muted)' }}>Обрано: {selectedDays.length}</span>
                      <button
                        onClick={() => closeDays(selectedDays)}
                        disabled={selectedDays.length === 0 || savingClosure}
                        style={{
                          ...ghostBtn,
                          padding: '9px 18px',
                          fontSize: 13,
                          background: 'var(--danger)',
                          borderColor: 'var(--dangerLine)',
                          color: 'var(--dangerText)',
                          opacity: selectedDays.length === 0 || savingClosure ? 0.5 : 1,
                          cursor: selectedDays.length === 0 ? 'default' : 'pointer',
                        }}
                      >
                        {savingClosure ? '…' : 'Закрити обрані'}
                      </button>
                    </>
                  )}

                  <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--muted)' }}>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 14,
                        height: 14,
                        borderRadius: 3,
                        background: 'var(--closed)',
                        border: '1px solid var(--closedLine)',
                      }}
                    />
                    закритий день
                  </span>
                </div>
                <div className={styles.month}>
                  {WEEKDAYS.map((w) => (
                    <div key={w} style={{ textAlign: 'center', fontSize: 12, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--muted)', paddingBottom: 6 }}>
                      {w}
                    </div>
                  ))}
                  {calendarCells.map((c, i) =>
                    c.day === null ? (
                      <div key={`e${i}`} style={{ minHeight: 64 }} />
                    ) : (
                      (() => {
                        const closed = Boolean(closureFor(c.ds));
                        const picked = selectedDays.includes(c.ds);
                        const strike =
                          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100' preserveAspectRatio='none'%3E%3Cline x1='0' y1='100' x2='100' y2='0' stroke='%23D98026' stroke-width='3' stroke-dasharray='7 5'/%3E%3C/svg%3E\")";
                        return (
                          <button
                            key={c.day}
                            aria-label={fmtDate(c.ds) + (closed ? ' · закрито' : ' · бронювань ' + c.count + ' · ' + c.rev + ' ₴')}
                            aria-pressed={multiSelect ? picked : undefined}
                            onClick={() => {
                              if (multiSelect) {
                                setSelectedDays((prev) =>
                                  prev.includes(c.ds) ? prev.filter((d) => d !== c.ds) : [...prev, c.ds],
                                );
                                return;
                              }
                              setDayAction(c.ds);
                            }}
                            title={
                              closed
                                ? 'День закритий · натисніть, щоб відкрити'
                                : multiSelect
                                ? 'Натисніть, щоб обрати'
                                : 'Натисніть, щоб забронювати або закрити'
                            }
                            style={{
                              minHeight: 64,
                              border: `${picked ? 2 : 1}px solid ${
                                picked ? 'var(--ink)' : closed ? 'var(--closedLine)' : c.isToday ? 'var(--ink)' : 'var(--line)'
                              }`,
                              borderRadius: 10,
                              padding: 7,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 2,
                              background: closed ? 'var(--closed)' : c.count ? 'var(--booked)' : 'var(--surface)',
                              backgroundImage: closed ? strike : undefined,
                              backgroundSize: closed ? '100% 100%' : undefined,
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ fontSize: 14, fontWeight: 500, color: closed ? 'var(--closedText)' : c.count ? 'var(--bookedText)' : 'var(--ink)' }}>
                              {c.day}
                            </span>
                            {closed ? (
                              <span className={styles.closed}>Закрито</span>
                            ) : c.count > 0 ? (
                              <>
                                <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 500 }}>{c.count}<span className={styles.suffix}> брон.</span></span>
                                <span className={styles.revenue}>{c.rev} ₴</span>
                              </>
                            ) : null}
                          </button>
                        );
                      })()
                    )
                  )}
                </div>
              </div>
            )}

            {/* ─── Ручне бронювання ──────────────────────────────────── */}
            {tab === 'manual' && (
              <div
                style={{ animation: 'fadeUp .4s ease', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 340px', gap: 28, alignItems: 'start' }}
                className={styles.manual}
              >
                <div>
                  <h2 style={{ fontWeight: 600, fontSize: 21, margin: '0 0 4px' }}>Ручне бронювання</h2>
                  <p style={{ color: 'var(--muted)', margin: '0 0 16px', fontSize: 14 }}>
                    Виберіть шезлонги на карті · обрано {mSpots.length} з {mAdults}
                  </p>
                  <PoolMap mode="manual" selected={mSpots} booked={mBooked} blocked={blocked} onSpotClick={mSpotClick} />
                </div>
                <div style={{ position: 'sticky', top: 90, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 22 }} className={styles.form}>
                  <label style={{ ...eyebrow, letterSpacing: 1.5 }}>Гість</label>
                  <input aria-label="Ім’я гостя" value={mName} onChange={(e) => setMName(e.target.value)} placeholder="Ім'я" style={fieldStyle} />
                  <input aria-label="Телефон гостя" type="tel" value={mPhone} onChange={(e) => setMPhone(e.target.value)} placeholder="Телефон" style={{ ...fieldStyle, marginTop: 10 }} />

                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    {([[true, 'Оплачено'], [false, 'Не оплачено']] as const).map(([v, label]) => (
                      <button
                        key={String(v)}
                        type="button"
                        onClick={() => setMPaid(v)}
                        style={{
                          ...ghostBtn,
                          flex: 1,
                          padding: '10px 12px',
                          fontSize: 13,
                          background: mPaid === v ? (v ? 'var(--booked)' : 'var(--closed)') : 'var(--surface)',
                          borderColor: mPaid === v ? (v ? 'var(--bookedLine)' : 'var(--closedLine)') : 'var(--line)',
                          color: mPaid === v ? (v ? 'var(--bookedText)' : 'var(--closedText)') : 'var(--muted)',
                          fontWeight: mPaid === v ? 700 : 500,
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                    Якщо гість платитиме на місці, виберіть «Не оплачено». Місце залишиться за ним.
                  </div>
                  <label style={{ ...eyebrow, letterSpacing: 1.5, display: 'block', marginTop: 14 }}>Дата</label>
                  <input
                    type="date"
                    value={mDate}
                    min={todayKyiv()}
                    onChange={(e) => {
                      setMDate(e.target.value);
                      setMSpots([]);
                    }}
                    style={fieldStyle}
                  />
                  <div
                    style={{
                      marginTop: 14,
                      padding: 9,
                      borderRadius: 10,
                      border: '1.5px solid var(--ink)',
                      background: 'var(--soft)',
                      textAlign: 'center',
                      fontFamily: 'inherit',
                      fontSize: 14,
                      color: 'var(--ink)',
                    }}
                  >
                    Цілий день · 10:00–20:00
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 14 }}>
                    <MiniCounter
                      label="Дорослі"
                      value={mAdults}
                      onMinus={() => adjM(setMAdults as any, -1, 1, 12, true)}
                      onPlus={() => adjM(setMAdults as any, 1, 1, 12, true)}
                    />
                    <MiniCounter
                      label="Діти"
                      value={mChildren}
                      onMinus={() => adjM(setMChildren as any, -1, 0, 12)}
                      onPlus={() => adjM(setMChildren as any, 1, 0, 12)}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
                    <span style={{ ...eyebrow, letterSpacing: 1.5 }}>Разом</span>
                    <span style={{ fontSize: 24, fontWeight: 600 }}>{mTotal} ₴</span>
                  </div>
                  <button onClick={manualSubmit} disabled={submitting} style={{ ...primaryBtnFull, marginTop: 14 }}>
                    {submitting ? 'Створення…' : 'Створити бронювання'}
                  </button>
                </div>
              </div>
            )}

            {/* ─── Блокування ────────────────────────────────────────── */}
            {tab === 'blocked' && (
              <div
                style={{ animation: 'fadeUp .4s ease', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 320px', gap: 28, alignItems: 'start' }}
                className={styles.manual}
              >
                <div>
                  <h2 style={{ fontWeight: 600, fontSize: 21, margin: '0 0 4px' }}>Блокування місць</h2>
                  <p style={{ color: 'var(--muted)', margin: '0 0 16px', fontSize: 14 }}>
                    Натисніть на шезлонг, щоб закрити його (ремонт / резерв). Зміни зберігаються одразу.
                  </p>
                  <PoolMap mode="block" selected={[]} booked={[]} blocked={blocked} onSpotClick={toggleBlock} />
                </div>
                <div style={{ position: 'sticky', top: 90, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 22 }} className={styles.form}>
                  <div style={{ ...eyebrow, letterSpacing: 1.5, marginBottom: 12 }}>Заблоковано зараз</div>
                  <div style={{ fontSize: 30, fontWeight: 600, minHeight: 38 }}>
                    {blocked.length ? blocked.slice().sort((a, b) => a - b).join(', ') : '—'}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 6 }}>
                    Заблоковані місця приховані від клієнтів і недоступні для бронювання. Клік по місцю одразу зберігається.
                  </div>

                  {blocked.length > 0 && (
                    <button onClick={clearBlocked} disabled={blockBusy} style={{ ...ghostBtnFull, marginTop: 18 }}>
                      Розблокувати всі
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* ─── Закриття днів (басейн) ────────────────────────────── */}
            {tab === 'closures' && (
              <div style={{ animation: 'fadeUp .4s ease' }}>
                <h2 style={{ fontWeight: 600, fontSize: 21, margin: '0 0 4px' }}>
                  Закриття днів
                </h2>
                <p style={{ color: 'var(--muted)', margin: '0 0 20px', fontSize: 14 }}>
                  У вибрані дні гості не зможуть бронювати басейн на сайті.
                </p>
                <div className={styles.closures}><Closures kind="pool" onToast={show} onChanged={reload} /></div>
              </div>
            )}

            {/* ─── Журнал входів ─────────────────────────────────────── */}
            {tab === 'logins' && (
              <div style={{ animation: 'fadeUp .4s ease' }}>
                <h2 style={{ fontWeight: 600, fontSize: 21, margin: '0 0 4px' }}>
                  Журнал входів
                </h2>
                <p style={{ color: 'var(--muted)', margin: '0 0 16px', fontSize: 14 }}>
                  Хто і коли заходив в адмін-панель (імʼя вводиться під час входу)
                </p>
                <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, overflow: 'hidden' }}>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1.4fr 1fr',
                      gap: 8,
                      padding: '14px 22px',
                      background: 'var(--soft)',
                      fontSize: 11,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: 'var(--muted)',
                    }}
                  >
                    <span>Імʼя та прізвище</span>
                    <span>Дата та час</span>
                  </div>
                  {logError ? (
                    <div role="alert" className={styles.empty}>
                      Не вдалося завантажити журнал входів.
                      <button onClick={loadLogins} style={ghostBtn}>Повторити</button>
                    </div>
                  ) : !logins ? (
                    <div role="status" className={styles.empty}>Завантаження…</div>
                  ) : logins.length === 0 && (
                    <div style={{ padding: 24, color: 'var(--muted)', fontSize: 14 }}>
                      Записів про входи ще немає.
                    </div>
                  )}
                  {!logError && logins?.map((l) => (
                    <div
                      key={l.id}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1.4fr 1fr',
                        gap: 8,
                        padding: '14px 22px',
                        borderBottom: '1px solid var(--soft)',
                        alignItems: 'center',
                        fontSize: 14,
                      }}
                    >
                      <span style={{ fontWeight: 500 }}>{l.name}</span>
                      <span style={{ color: 'var(--muted)' }}>{fmtDateTime(l.logged_in_at)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ─── Звіти (під окремим паролем) ─────────────────────────── */}
            {tab === 'scan' && <div className={styles.scanner}><Scanner onToast={show} /></div>}

            {tab === 'reports' && (
              <div style={{ animation: 'fadeUp .4s ease' }}>
                {reportsUnlocked ? (
                  <RevenueReport
                    title="Звіт · Басейн"
                    items={bookings.map((b) => ({ amount: b.amount || 0, dateKey: b.date }))}
                  />
                ) : (
                  <ReportsGate onUnlock={() => setReportsUnlocked(true)} />
                )}
              </div>
            )}
          </>
        )}
      </div>

      {dayAction && (() => {
        const ds = dayAction;
        const closed = Boolean(closureFor(ds));
        const dayB = active.filter((b) => b.date === ds);
        const btn = {
          width: '100%',
          padding: '14px 18px',
          borderRadius: 12,
          border: '1px solid var(--line)',
          background: 'var(--surface)',
          fontFamily: 'inherit',
          fontSize: 15,
          fontWeight: 600,
          cursor: 'pointer',
          textAlign: 'left' as const,
        };
        return (
          <Modal title={fmtDate(ds)} subtitle={closed ? 'День закритий' : `${dayB.length} бронювань`} onClose={() => setDayAction(null)}>
            <div style={{ display: 'grid', gap: 10 }}>
              {closed ? (
                <button
                  onClick={() => reopenDay(ds)}
                  disabled={savingClosure}
                  style={{ ...btn, background: 'var(--booked)', borderColor: 'var(--bookedLine)', color: 'var(--bookedText)' }}
                >
                  {savingClosure ? '…' : 'Відкрити день'}
                  <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                    Знову приймати бронювання на цю дату
                  </div>
                </button>
              ) : (
                <>
                  <button
                    onClick={() => {
                      setMDate(ds);
                      setTab('manual');
                      setDayAction(null);
                    }}
                    style={btn}
                  >
                    Ручне бронювання
                    <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                      Оформити гостя на цю дату
                    </div>
                  </button>

                  <button
                    onClick={() => closeDays([ds])}
                    disabled={savingClosure}
                    style={{ ...btn, background: 'var(--danger)', borderColor: 'var(--dangerLine)', color: 'var(--dangerText)' }}
                  >
                    {savingClosure ? '…' : 'Закрити день'}
                    <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                      Сайт не прийматиме бронювання на цю дату
                    </div>
                  </button>
                </>
              )}

              {dayB.length > 0 && (
                <button
                  onClick={() => {
                    setDetailDay(ds);
                    setDayAction(null);
                  }}
                  style={btn}
                >
                  Переглянути бронювання ({dayB.length})
                  <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                    Список гостей на цю дату
                  </div>
                </button>
              )}
            </div>
          </Modal>
        );
      })()}

      {detailBooking && (
        <PoolBookingDetail
          b={detailBooking}
          onClose={() => setDetailBooking(null)}
          onCancel={(id) => {
            if (!window.confirm(`Скасувати бронювання ${detailBooking.code}?`)) return;
            cancelBooking(id);
            setDetailBooking(null);
          }}
          onSaved={reload}
          onToast={show}
        />
      )}

      {detailDay && (
        <Modal
          title={fmtDate(detailDay)}
          subtitle={`${active.filter((b) => b.date === detailDay).length} бронювань · ${sumAmount(
            active.filter((b) => b.date === detailDay)
          )} ₴`}
          onClose={() => setDetailDay(null)}
        >
          <div style={{ display: 'grid', gap: 10 }}>
            {active
              .filter((b) => b.date === detailDay)
              .map((b) => (
                <div
                  key={b.id}
                  onClick={() => {
                    setDetailBooking(b);
                    setDetailDay(null);
                  }}
                  style={{
                    border: '1px solid var(--line)',
                    borderRadius: 12,
                    padding: 14,
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{b.code}</div>
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>{b.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Місця: {b.spots.slice().sort((x, y) => x - y).join(', ')}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontWeight: 600 }}>{b.amount} ₴</div>
                    <StatusPill cancelled={b.status !== 'active'} paid={b.paid} />
                  </div>
                </div>
              ))}
          </div>
        </Modal>
      )}

      <Toast message={message} />

    </div>
  );
}

// ── Модальні картки з повною інформацією ──────────────────────────────────
function Modal({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const modal = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement;
    modal.current?.querySelector('button')?.focus();
    return () => { if (back instanceof HTMLElement) back.focus(); };
  }, []);

  return (
    <div
      ref={modal}
      role="dialog" aria-modal="true" aria-label={title} className={styles.modal}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
        if (event.key !== 'Tab') return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, textarea:enabled, a[href]');
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        background: 'rgba(0,0,0,0.38)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface)',
          borderRadius: 20,
          width: '100%',
          maxWidth: 520,
          maxHeight: '85vh',
          overflowY: 'auto',
          padding: 24,
          animation: 'fadeUp .22s ease',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h3 style={{ fontSize: 21, fontWeight: 600, margin: 0 }}>{title}</h3>
            {subtitle ? <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>{subtitle}</div> : null}
          </div>
          <button
            onClick={onClose}
            aria-label="Закрити"
            style={{
              border: 'none',
              background: 'var(--soft)',
              width: 32,
              height: 32,
              minWidth: 32,
              borderRadius: '50%',
              cursor: 'pointer',
              fontSize: 20,
              lineHeight: 1,
              color: 'var(--muted)',
            }}
          >
            ×
          </button>
        </div>
        <div style={{ marginTop: 16 }}>{children}</div>
      </div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(80px, 29%) minmax(0, 1fr)',
        gap: 12,
        padding: '11px 0',
        borderTop: '1px solid var(--line)',
        fontSize: 14,
        alignItems: 'baseline',
      }}
    >
      <span style={{ color: 'var(--muted)', fontSize: 13 }}>{label}</span>
      <span style={{ wordBreak: 'break-word' }}>{value}</span>
    </div>
  );
}

function StatusPill({ cancelled, paid }: { cancelled: boolean; paid: boolean }) {
  const s = cancelled
    ? { bg: 'var(--soft)', c: 'var(--muted)', t: 'Скасовано' }
    : paid
    ? { bg: 'var(--booked)', c: 'var(--bookedText)', t: 'Оплачено' }
    : { bg: 'var(--closed)', c: 'var(--closedText)', t: 'Очікує оплати' };
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '4px 12px',
        borderRadius: 999,
        background: s.bg,
        color: s.c,
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      {s.t}
    </span>
  );
}

function PoolBookingDetail({
  b,
  onClose,
  onCancel,
  onSaved,
  onToast,
}: {
  b: Booking;
  onClose: () => void;
  onCancel: (id: string) => void;
  onSaved?: () => void;
  onToast?: (m: string) => void;
}) {
  const cancelled = b.status !== 'active';
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    name: b.name || '',
    phone: b.phone || '',
    date: b.date,
    spots: b.spots.slice().sort((x, y) => x - y).join(', '),
    adults: b.adults,
    children: b.children,
    amount: b.amount,
    paid: b.paid,
  });

  const save = async () => {
    const spots = form.spots
      .split(/[,\s]+/)
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (spots.length === 0) {
      onToast?.('Вкажіть хоча б одне місце.');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch(`/api/bookings/${b.id}/edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          phone: form.phone,
          date: form.date,
          spots,
          adults: Number(form.adults),
          children: Number(form.children),
          amount: Number(form.amount),
          paid: form.paid,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        onToast?.(j.message || 'Не вдалося зберегти зміни.');
        setBusy(false);
        return;
      }
      onToast?.('Зміни збережено');
      onSaved?.();
      onClose();
    } catch {
      onToast?.('Помилка мережі.');
      setBusy(false);
    }
  };

  if (edit) {
    return (
      <Modal title={`Редагування ${b.code}`} onClose={() => setEdit(false)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Гість
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Телефон
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Дата (перенесення на інший день)
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Місця (через кому)
            <input value={form.spots} onChange={(e) => setForm({ ...form, spots: e.target.value })} placeholder="4, 5, 15" style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Дорослих
              <input type="number" min={0} value={form.adults} onChange={(e) => setForm({ ...form, adults: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Дітей
              <input type="number" min={0} value={form.children} onChange={(e) => setForm({ ...form, children: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Сума ₴
              <input type="number" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
          </div>
          <div>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>Статус оплати</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {([[true, 'Оплачено'], [false, 'Не оплачено']] as const).map(([v, label]) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setForm({ ...form, paid: v })}
                  style={{
                    ...ghostBtn,
                    flex: 1,
                    padding: '10px 12px',
                    fontSize: 13,
                    background: form.paid === v ? (v ? 'var(--booked)' : 'var(--closed)') : 'var(--surface)',
                    borderColor: form.paid === v ? (v ? 'var(--bookedLine)' : 'var(--closedLine)') : 'var(--line)',
                    color: form.paid === v ? (v ? 'var(--bookedText)' : 'var(--closedText)') : 'var(--muted)',
                    fontWeight: form.paid === v ? 700 : 500,
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button onClick={save} disabled={busy} style={{ ...primaryBtnFull, opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Зберігаю…' : 'Зберегти зміни'}
          </button>
          <button onClick={() => setEdit(false)} style={ghostBtnFull}>
            Скасувати редагування
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={b.code}
      subtitle={`${fmtDate(b.date)} · ${b.session === 'day' ? 'Цілий день' : 'Вечір'}`}
      onClose={onClose}
    >
      <div style={{ marginBottom: 6 }}>
        <StatusPill cancelled={cancelled} paid={b.paid} />
      </div>
      <DetailRow label="Гість" value={b.name} />
      <DetailRow
        label="Телефон"
        value={b.phone ? <a href={`tel:${b.phone}`} style={{ color: 'var(--ink)' }}>{b.phone}</a> : '—'}
      />
      <DetailRow label="Місця" value={b.spots.slice().sort((x, y) => x - y).join(', ') || '—'} />
      <DetailRow
        label="Гості"
        value={`${b.adults} дор.${b.children ? ` · ${b.children} діт.` : ''}${
          b.kids110 ? ` · ${b.kids110} до 110 см` : ''
        }`}
      />
      <DetailRow label="Сума" value={<strong>{b.amount} ₴</strong>} />
      {b.created_at ? <DetailRow label="Створено" value={fmtDateTime(b.created_at)} /> : null}
      {!cancelled && (
        <button onClick={() => setEdit(true)} style={{ ...ghostBtnFull, marginTop: 14 }}>
          Редагувати бронювання
        </button>
      )}
      {b.paid && b.status === 'active' && (
        <a
          href={`/api/wallet?code=${b.code}&t=${b.id}`}
          style={{
            display: 'block',
            marginTop: 12,
            padding: '12px 16px',
            borderRadius: 12,
            border: '1px solid var(--line)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontFamily: 'inherit',
            fontSize: 14,
            fontWeight: 600,
            textAlign: 'center',
            textDecoration: 'none',
          }}
        >
          Квиток Apple Wallet
        </a>
      )}
      {!cancelled && (
        <button
          onClick={() => onCancel(b.id)}
          style={{
            marginTop: 18,
            width: '100%',
            padding: '12px 16px',
            borderRadius: 12,
            border: '1px solid var(--dangerLine)',
            background: 'var(--danger)',
            color: 'var(--dangerText)',
            fontFamily: 'inherit',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Скасувати бронювання
        </button>
      )}
    </Modal>
  );
}

function RoomBookingDetail({
  b,
  onClose,
  onSaved,
  onToast,
}: {
  b: RoomBooking;
  onClose: () => void;
  onSaved?: () => void;
  onToast?: (m: string) => void;
}) {
  const cat = categoryById(b.category);
  const cancelled = b.status !== 'active';
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    name: b.name || '',
    phone: b.phone || '',
    room: b.room,
    check_in: b.check_in,
    check_out: b.check_out,
    guests: b.guests,
    extra_bed: b.extra_bed,
    amount: b.amount,
    paid: b.paid,
  });

  const save = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/rooms/bookings/${b.id}/edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          phone: form.phone,
          room: Number(form.room),
          check_in: form.check_in,
          check_out: form.check_out,
          guests: Number(form.guests),
          extra_bed: form.extra_bed,
          amount: Number(form.amount),
          paid: form.paid,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        onToast?.(j.message || 'Не вдалося зберегти зміни.');
        setBusy(false);
        return;
      }
      onToast?.('Зміни збережено');
      onSaved?.();
      onClose();
    } catch {
      onToast?.('Помилка мережі.');
      setBusy(false);
    }
  };

  if (edit) {
    return (
      <Modal title={`Редагування ${b.code}`} onClose={() => setEdit(false)}>
        <div style={{ display: 'grid', gap: 12 }}>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Гість
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Телефон
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
          </label>
          <label style={{ fontSize: 13, color: 'var(--muted)' }}>
            Номер
            <select value={form.room} onChange={(e) => setForm({ ...form, room: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }}>
              {ALL_ROOMS.map((r) => (
                <option key={r} value={r}>
                  №{r} · {ROOM_TO_CATEGORY[r]?.title || ''}
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Заїзд
              <input type="date" value={form.check_in} onChange={(e) => setForm({ ...form, check_in: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Виїзд
              <input type="date" value={form.check_out} onChange={(e) => setForm({ ...form, check_out: e.target.value })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Гостей
              <input type="number" min={1} value={form.guests} onChange={(e) => setForm({ ...form, guests: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
            <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
              Сума ₴
              <input type="number" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} style={{ ...fieldStyle, marginTop: 4 }} />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <input type="checkbox" checked={form.extra_bed} onChange={(e) => setForm({ ...form, extra_bed: e.target.checked })} />
            Додаткове ліжко
          </label>
          <div>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>Статус оплати</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {([[true, 'Оплачено'], [false, 'Не оплачено']] as const).map(([v, label]) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setForm({ ...form, paid: v })}
                  style={{
                    ...ghostBtn,
                    flex: 1,
                    padding: '10px 12px',
                    fontSize: 13,
                    background: form.paid === v ? (v ? 'var(--booked)' : 'var(--closed)') : 'var(--surface)',
                    borderColor: form.paid === v ? (v ? 'var(--bookedLine)' : 'var(--closedLine)') : 'var(--line)',
                    color: form.paid === v ? (v ? 'var(--bookedText)' : 'var(--closedText)') : 'var(--muted)',
                    fontWeight: form.paid === v ? 700 : 500,
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button onClick={save} disabled={busy} style={{ ...primaryBtnFull, opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Зберігаю…' : 'Зберегти зміни'}
          </button>
          <button onClick={() => setEdit(false)} style={ghostBtnFull}>
            Скасувати редагування
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={b.code} subtitle={`${fmtDateHB(b.check_in)} → ${fmtDateHB(b.check_out)}`} onClose={onClose}>
      <div style={{ marginBottom: 6 }}>
        <StatusPill cancelled={cancelled} paid={b.paid} />
      </div>
      <DetailRow label="Гість" value={b.name} />
      <DetailRow
        label="Телефон"
        value={b.phone ? <a href={`tel:${b.phone}`} style={{ color: 'var(--ink)' }}>{b.phone}</a> : '—'}
      />
      {b.email ? (
        <DetailRow
          label="Пошта"
          value={<a href={`mailto:${b.email}`} style={{ color: 'var(--ink)' }}>{b.email}</a>}
        />
      ) : null}
      <DetailRow label="Номер" value={`№${b.room} · ${cat ? cat.title : b.category}`} />
      <DetailRow label="Ночей" value={`${b.nights} ${nightsWordHB(b.nights)}`} />
      <DetailRow
        label="Гості"
        value={`${b.guests} гост.${b.extra_bed ? ' · дод. ліжко' : ''}`}
      />
      <DetailRow label="Сума" value={<strong>{b.amount} ₴</strong>} />
      {b.created_at ? <DetailRow label="Створено" value={fmtDateTime(b.created_at)} /> : null}
      {!cancelled && (
        <button onClick={() => setEdit(true)} style={{ ...ghostBtnFull, marginTop: 14 }}>
          Редагувати бронювання
        </button>
      )}
      {b.paid && b.status === 'active' && (
        <a
          href={`/api/wallet?code=${b.code}&t=${b.id}`}
          style={{
            display: 'block',
            marginTop: 12,
            padding: '12px 16px',
            borderRadius: 12,
            border: '1px solid var(--line)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontFamily: 'inherit',
            fontSize: 14,
            fontWeight: 600,
            textAlign: 'center',
            textDecoration: 'none',
          }}
        >
          Квиток Apple Wallet
        </a>
      )}
    </Modal>
  );
}

function MiniCounter({
  label,
  value,
  onMinus,
  onPlus,
}: {
  label: string;
  value: number;
  onMinus: () => void;
  onPlus: () => void;
}) {
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 10, textAlign: 'center' }}>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
        <button onClick={onMinus} style={stepBtnSm} aria-label={`${label}: менше`}>
          –
        </button>
        <span style={{ fontWeight: 500 }}>{value}</span>
        <button onClick={onPlus} style={stepBtnSm} aria-label={`${label}: більше`}>
          +
        </button>
      </div>
    </div>
  );
}

// ── Розділ «Готель»: перегляд усіх бронювань номерів ──────────────────────
const MONTHS_HB = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
function fmtDateHB(iso: string): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_HB[m - 1]} ${y}`;
}
function nightsWordHB(n: number): string {
  const a = n % 10;
  const b = n % 100;
  if (a === 1 && b !== 11) return 'ніч';
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return 'ночі';
  return 'ночей';
}

function Search({ value, onChange, hotel }: { value: string; onChange: (text: string) => void; hotel?: boolean }) {
  const label = hotel ? 'Ім’я, телефон, номер або код' : 'Ім’я, телефон або код';
  return (
    <label className={styles.search}>
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
        <circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" strokeLinecap="round" />
      </svg>
      <input type="search" aria-label={label} value={value} onChange={event => onChange(event.target.value)} placeholder={label} />
    </label>
  );
}

function BookingRows<T extends Booking | RoomBooking>({ list, onSelect }: { list: T[]; onSelect: (row: T) => void }) {
  const [limit, setLimit] = useState(40);
  const today = todayKyiv();
  if (!list.length) return <div className={styles.empty}>За цими умовами бронювань немає.</div>;
  const total = list.reduce((sum, b) => sum + (b.amount || 0), 0);
  return (
    <>
      <div className={styles.summary} role="status">
        <span>Бронювань · {list.length}</span><span>Сума · {total.toLocaleString('uk-UA')} ₴</span>
      </div>
      <div className={styles.list}>
        <div className={styles.legend} aria-hidden="true">
          <span>Гість</span><span>{'room' in list[0] ? 'Номер' : 'Шезлонги'}</span>
          <span>Дати</span><span>Оплата</span>
        </div>
        {list.slice(0, limit).map(b => (
          <button type="button" className={styles.row} key={b.id} onClick={() => onSelect(b)} aria-haspopup="dialog">
            <span className={styles.guest}>
              <strong>{b.name || b.code}</strong>
              <small>{b.phone}</small>
            </span>
            {'room' in b ? (
              <>
                <span className={styles.unit}>
                  №{b.room} · {categoryById(b.category)?.title || b.category}
                  <small>{b.guests} гост.{b.extra_bed ? ' · дод. ліжко' : ''}</small>
                </span>
                <span className={styles.date}>
                  {fmtDateHB(b.check_in)} → {fmtDateHB(b.check_out)}
                  <small>
                    {b.check_out === today ? 'Виїзд сьогодні · ' : b.check_in === today ? 'Заїзд сьогодні · ' : ''}
                    {b.nights} {nightsWordHB(b.nights)} · {b.code}
                  </small>
                </span>
              </>
            ) : (
              <>
                <span className={styles.unit}>№{b.spots.slice().sort((x, y) => x - y).join(', ')}</span>
                <span className={styles.date}>{fmtDateHB(b.date)}<small>{b.session === 'day' ? 'День' : 'Вечір'} · {b.code}</small></span>
              </>
            )}
            <span className={styles.pay}>
              <strong>{(b.amount || 0).toLocaleString('uk-UA')} ₴</strong>
              <StatusPill cancelled={b.status !== 'active'} paid={b.paid} />
            </span>
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m8 5 5 5-5 5" /></svg>
          </button>
        ))}
        {limit < list.length && (
          <button className={styles.next} onClick={() => setLimit(count => count + 40)}>
            Показати ще · {list.length - limit}
          </button>
        )}
      </div>
    </>
  );
}

function HotelBookings({
  roomBookings,
  onSelect,
  mode = 'current',
}: {
  roomBookings: RoomBooking[];
  onSelect: (b: RoomBooking) => void;
  /** current — актуальні (виїзд сьогодні або пізніше); history — минулі */
  mode?: 'current' | 'history';
}) {
  const today = todayKyiv();
  const [filter, setFilter] = useState<'today' | 'upcoming' | 'all'>('all');
  const [query, setQuery] = useState('');

  const matches = (b: RoomBooking, q: string) => {
    const t = q.trim().toLowerCase();
    if (!t) return true;
    return (
      (b.name || '').toLowerCase().includes(t) ||
      (b.code || '').toLowerCase().includes(t) ||
      (b.email || '').toLowerCase().includes(t) ||
      String(b.room).includes(t) ||
      (b.phone || '').replace(/\D/g, '').includes(t.replace(/\D/g, '') || '\u0000')
    );
  };

  // Минулі — ті, що вже виїхали; актуальні — решта
  const past = roomBookings.filter((b) => b.check_out < today).sort((a, b) => b.check_out.localeCompare(a.check_out));
  const current = roomBookings.filter((b) => b.check_out >= today);

  const list =
    mode === 'history'
      ? past.filter((b) => matches(b, query))
      : (filter === 'today'
          ? current.filter((b) => b.check_in <= today && today < b.check_out)
          : filter === 'upcoming'
          ? current.filter((b) => b.check_in > today)
          : current
        ).filter((b) => matches(b, query));

  return (
    <>
      <div className={styles.filters}>
        {mode === 'current' && (
          <div className={styles.switcher}>
            {([['all', 'Актуальні'], ['today', 'Проживають'], ['upcoming', 'Майбутні']] as const).map(([id, label]) => (
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
            ))}
          </div>
        )}
        <Search value={query} onChange={setQuery} hotel />
      </div>
      <BookingRows key={mode + filter + query} list={list} onSelect={onSelect} />
    </>
  );
}

// ── Розділ «Готель»: Огляд / Бронювання / Календар зайнятості ─────────────
const WD_HB = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const CAL_DAYS = 14;

// ── Розділ «Вакансії»: заявки кандидатів із сайту ─────────────────────────
function AppRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(85px, 22%) minmax(0, 1fr)', gap: 10, alignItems: 'start' }}>
      <span style={{ color: 'var(--muted)', fontSize: 13 }}>{label}</span>
      <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{value}</span>
    </div>
  );
}

function VacanciesSection({
  applications,
  onToast,
  onChanged,
}: {
  applications: JobApplication[];
  onToast: (m: string) => void;
  onChanged: () => void;
}) {
  const [deleting, setDeleting] = useState<string | null>(null);

  async function remove(id: string) {
    if (!window.confirm('Видалити цю заявку?')) return;
    setDeleting(id);
    try {
      const r = await fetch(`/api/vacancies?id=${id}`, { method: 'DELETE' });
      if (!r.ok) {
        onToast('Не вдалося видалити заявку.');
        setDeleting(null);
        return;
      }
      onToast('Заявку видалено.');
      onChanged();
    } catch {
      onToast('Помилка мережі.');
      setDeleting(null);
    }
  }

  if (applications.length === 0) {
    return (
      <div className={styles.empty}>
        Заявок ще немає. Тут з’являться анкети кандидатів із сайту.
      </div>
    );
  }

  return (
    <div style={{ animation: 'fadeUp .4s ease' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ fontSize: 21, fontWeight: 600, margin: 0 }}>Заявки на вакансії</h2>
        <span style={{ fontSize: 13, color: 'var(--muted)' }}>Усього: {applications.length}</span>
      </div>
      <div style={{ display: 'grid', gap: 14 }}>
        {applications.map((a) => (
          <div key={a.id} style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 20 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <span
                  style={{
                    display: 'inline-block',
                    padding: '4px 12px',
                    borderRadius: 100,
                    background: 'var(--ink)',
                    color: 'var(--paper)',
                    fontSize: 12,
                    fontWeight: 600,
                    marginBottom: 8,
                  }}
                >
                  {POSITION_LABELS[a.position] || a.position}
                </span>
                <div style={{ fontSize: 22, fontWeight: 600 }}>
                  {a.first_name} {a.last_name}
                  {a.age ? (
                    <span style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 400 }}>, {a.age} р.</span>
                  ) : null}
                </div>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{fmtDateTime(a.created_at)}</div>
            </div>

            <div style={{ marginTop: 12, display: 'grid', gap: 8, fontSize: 14, color: 'var(--ink)' }}>
              <AppRow label="Контакти" value={a.contact} />
              <AppRow label="Проживання" value={a.residence} />
              <AppRow label="Досвід" value={a.experience} />
              <AppRow label="Навички" value={a.skills} />
              {a.resume ? <AppRow label="Резюме" value={a.resume} /> : null}
            </div>

            <button
              onClick={() => remove(a.id)}
              disabled={deleting === a.id}
              style={{
                marginTop: 14,
                padding: '8px 16px',
                borderRadius: 100,
                border: '1px solid var(--dangerLine)',
                background: 'var(--danger)',
                color: 'var(--dangerText)',
                fontFamily: 'inherit',
                fontSize: 13,
                fontWeight: 600,
                cursor: deleting === a.id ? 'default' : 'pointer',
              }}
            >
              {deleting === a.id ? '…' : 'Видалити'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Розділ «Звіти»: доступ під окремим паролем + зведення доходу ──────────
function ReportsGate({ onUnlock }: { onUnlock: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy,setBusy] = useState(false);
  const submit = async () => {
    if(busy||!pw)return;
    setBusy(true);
    try {
      const res=await fetch('/api/reports/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw})});
      if(res.ok&&(await res.json()).ok===true)onUnlock();
      else setErr(res.status===429?'Зачекайте хвилину перед новою спробою.':res.status===403?'Невірний пароль.':'Перевірте доступ до панелі.');
    } catch {setErr('Спробуйте ще раз.');}
    finally {setBusy(false);}
  };
  return (
    <div style={{ maxWidth: 380, margin: '48px auto', textAlign: 'center', animation: 'fadeUp .4s ease' }}>
      <div style={{ fontSize: 21, fontWeight: 600, marginBottom: 6 }}>Розділ «Звіти»</div>
      <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 20 }}>Доступ до фінансових звітів захищено окремим паролем.</p>
      <input
        type="password"
        value={pw}
        onChange={(e) => {
          setPw(e.target.value);
          setErr('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
        placeholder="Пароль"
        style={{ ...fieldStyle, textAlign: 'center', letterSpacing: 2 }}
        autoFocus
      />
      {err && <div style={{ color: 'var(--dangerText)', fontSize: 13, marginTop: 8 }} role="alert">{err}</div>}
      <button disabled={busy||!pw} onClick={submit} style={{ ...primaryBtnFull, marginTop: 14 }}>
        Відкрити
      </button>
    </div>
  );
}

function RevenueReport({ title, items }: { title: string; items: { amount: number; dateKey: string }[] }) {
  const now = new Date(todayKyiv() + 'T12:00:00');
  const curYear = now.getFullYear();
  const curMonthKey = `${curYear}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const total = items.reduce((s, b) => s + b.amount, 0);
  const thisYear = items.filter((b) => b.dateKey.slice(0, 4) === String(curYear)).reduce((s, b) => s + b.amount, 0);
  const thisMonth = items.filter((b) => b.dateKey.slice(0, 7) === curMonthKey).reduce((s, b) => s + b.amount, 0);

  const rows = MONTHS_FULL.map((name, i) => {
    const mk = `${curYear}-${String(i + 1).padStart(2, '0')}`;
    const mItems = items.filter((b) => b.dateKey.slice(0, 7) === mk);
    return { name, sum: mItems.reduce((s, b) => s + b.amount, 0), count: mItems.length };
  }).filter((r) => r.count > 0);

  const cardStyle = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: 20 } as const;

  return (
    <div style={{ animation: 'fadeUp .4s ease' }}>
      <h2 style={{ fontSize: 21, fontWeight: 600, margin: '0 0 16px' }}>{title}</h2>
      <div className={styles.stats}>
        <div style={cardStyle}>
          <div style={{ ...eyebrow, letterSpacing: 1.5 }}>Цей місяць</div>
          <div style={{ fontSize: 32, fontWeight: 600, marginTop: 6 }}>{thisMonth} ₴</div>
        </div>
        <div style={cardStyle}>
          <div style={{ ...eyebrow, letterSpacing: 1.5 }}>Цей рік</div>
          <div style={{ fontSize: 32, fontWeight: 600, marginTop: 6 }}>{thisYear} ₴</div>
        </div>
        <div style={cardStyle}>
          <div style={{ ...eyebrow, letterSpacing: 1.5 }}>За весь час</div>
          <div style={{ fontSize: 32, fontWeight: 600, marginTop: 6 }}>{total} ₴</div>
        </div>
      </div>

      <h3 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 12px' }}>По місяцях · {curYear}</h3>
      {rows.length === 0 ? (
        <div style={{ color: 'var(--muted)', padding: '20px 0' }}>Даних за цей рік ще немає.</div>
      ) : (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, overflow: 'hidden' }}>
          {rows.map((r, idx) => (
            <div
              key={r.name}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '14px 20px',
                borderTop: idx === 0 ? 'none' : '1px solid var(--line)',
              }}
            >
              <span style={{ fontWeight: 500 }}>{r.name}</span>
              <span style={{ display: 'flex', gap: 16, alignItems: 'baseline' }}>
                <span style={{ fontSize: 13, color: 'var(--muted)' }}>{r.count} бронювань</span>
                <span style={{ fontSize: 18, fontWeight: 600 }}>{r.sum} ₴</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HotelSection({
  roomBookings,
  onToast,
  reportsUnlocked,
  onUnlockReports,
  onChanged,
}: {
  roomBookings: RoomBooking[];
  onToast: (m: string) => void;
  reportsUnlocked: boolean;
  onUnlockReports: () => void;
  onChanged: () => void;
}) {
  const [hotelTab, setHotelTab] = useState<HotelTab>('overview');
  const [detailRB, setDetailRB] = useState<RoomBooking | null>(null);
  const [roomClosures, setRoomClosures] = useState<Closure[]>([]);
  const [hMulti, setHMulti] = useState(false);
  const [hSel, setHSel] = useState<string[]>([]); // ключі "номер|дата"
  const [hCell, setHCell] = useState<{ room: number; date: string } | null>(null);
  const [hBusy, setHBusy] = useState(false);
  const [hDrag, setHDrag] = useState<{ room: number; date: string } | null>(null);
  const [hForm, setHForm] = useState<{ open: boolean; name: string; phone: string; nights: number; guests: number; extraBed: boolean; paid: boolean }>(
    { open: false, name: '', phone: '', nights: 1, guests: 2, extraBed: false, paid: true },
  );

  const [closureState, setClosureState] = useState<'loading' | 'ready' | 'error'>('loading');
  const loadRoomClosures = useCallback(async () => {
    setClosureState('loading');
    try {
      const data = await readDesk<{ closures: Closure[] }>('/api/rooms/closures');
      if (!Array.isArray(data.closures)) throw new Error('Не вдалося оновити закриття');
      setRoomClosures(data.closures);
      setClosureState('ready');
    } catch {
      setClosureState('error');
    }
  }, []);
  useEffect(() => {
    if (hotelTab === 'calendar') void loadRoomClosures();
    else setClosureState('loading');
  }, [loadRoomClosures, hotelTab]);

  // Протягування завершується, навіть якщо кнопку відпустили поза сіткою
  useEffect(() => {
    if (!hDrag) return;
    const stop = () => setHDrag(null);
    window.addEventListener('mouseup', stop);
    window.addEventListener('touchend', stop);
    return () => {
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('touchend', stop);
    };
  }, [hDrag]);

  // Чи закритий конкретний номер на конкретну дату
  // Виділяє прямокутник клітинок між початком протягування й поточною
  const selectRange = useCallback(
    (from: { room: number; date: string }, to: { room: number; date: string }, dayList: string[]) => {
      const rooms = ALL_ROOMS;
      const r1 = rooms.indexOf(from.room);
      const r2 = rooms.indexOf(to.room);
      const d1 = dayList.indexOf(from.date);
      const d2 = dayList.indexOf(to.date);
      if (r1 < 0 || r2 < 0 || d1 < 0 || d2 < 0) return;
      const keys: string[] = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
        for (let d = Math.min(d1, d2); d <= Math.max(d1, d2); d++) {
          keys.push(`${rooms[r]}|${dayList[d]}`);
        }
      }
      setHSel(keys);
    },
    [],
  );

  const roomClosedAt = useCallback(
    (room: number, ds: string): Closure | null => {
      const dow = new Date(`${ds}T00:00:00`).getDay();
      return (
        roomClosures.find(
          (c) =>
            (c.room === null || c.room === undefined || c.room === room) &&
            ds >= c.start_date &&
            ds <= c.end_date &&
            (!c.weekdays || c.weekdays.length === 0 || c.weekdays.includes(dow)),
        ) || null
      );
    },
    [roomClosures],
  );

  // Закрити обрані клітинки (номер + дата)
  const closeCells = async (cells: { room: number; date: string }[]) => {
    if (cells.length === 0) return;
    setHBusy(true);
    try {
      for (const c of cells) {
        const r = await fetch('/api/rooms/closures', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room: c.room, start_date: c.date, end_date: c.date, note: null }),
        });
        if (!r.ok) throw new Error();
      }
      onToast(cells.length === 1 ? 'Номер закрито' : `Закрито клітинок: ${cells.length}`);
      setHSel([]);
      setHMulti(false);
      setHCell(null);
      loadRoomClosures();
    } catch {
      onToast('Не вдалося закрити.');
    } finally {
      setHBusy(false);
    }
  };

  const reopenCell = async (room: number, ds: string) => {
    const c = roomClosedAt(room, ds);
    if (!c) return;
    if (c.room == null) {
      if (!window.confirm('Це закриття всього готелю. Зняти його для всіх номерів на весь період?')) return;
    } else if (c.start_date !== c.end_date && !window.confirm('Ця клітинка входить у період закриття. Видалити весь період?')) return;
    setHBusy(true);
    try {
      const r = await fetch(`/api/rooms/closures?id=${c.id}`, { method: 'DELETE' });
      if (!r.ok) throw new Error();
      onToast('Номер відкрито');
      setHCell(null);
      loadRoomClosures();
    } catch {
      onToast('Не вдалося відкрити.');
    } finally {
      setHBusy(false);
    }
  };
  const [calStart, setCalStart] = useState<string>(todayKyiv);

  const today = todayKyiv();
  const active = roomBookings;

  // KPI
  const openStays = active.filter(b => b.check_out >= today).length;
  const checkinsToday = active.filter((b) => b.check_in === today).length;
  const occupiedToday = new Set(
    active.filter((b) => b.check_in <= today && today < b.check_out).map((b) => b.room)
  ).size;
  const upcoming = active.filter((b) => b.check_in > today).length;

  const arrivals = active.filter(b => b.check_in >= today).sort((a, b) => a.check_in.localeCompare(b.check_in)).slice(0, 6);
  const kpis = [
    { label: 'Активні бронювання', value: String(openStays) },
    { label: 'Зайнято сьогодні', value: `${occupiedToday}/${ALL_ROOMS.length}`, sub: 'номерів' },
    { label: 'Заїзди сьогодні', value: String(checkinsToday) },
    { label: 'Майбутні', value: String(upcoming), sub: 'заїздів' },
  ];

  // Календар: дні вікна
  const days: string[] = [];
  for (let i = 0; i < CAL_DAYS; i++) days.push(addDays(calStart, i));

  // Пошук бронювання, що покриває конкретний номер+дату
  const bookingAt = (room: number, day: string) =>
    active.find((b) => b.room === room && b.check_in <= day && day < b.check_out);

  return (
    <div>
      <SectionTabs tabs={HOTEL_TABS} value={hotelTab} onChange={setHotelTab} />

      {hotelTab === 'overview' && (
        <div style={{ animation: 'fadeUp .3s ease' }}>
          <div className={styles.hotelStats}>
            {kpis.map((k) => (
              <div key={k.label} style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 16, padding: '18px 20px' }}>
                <div style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 8 }}>{k.label}</div>
                <div style={{ fontSize: 30, fontWeight: 600 }}>{k.value}</div>
                {k.sub && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{k.sub}</div>}
              </div>
            ))}
          </div>

          <h3 className={styles.groupTitle}>Найближчі заїзди</h3>
          {arrivals.length === 0 ? (
            <div className={styles.empty}>Немає майбутніх заїздів.</div>
          ) : (
            <div className={styles.list}>
              {arrivals.map(b => (
                <button key={b.id} className={styles.recent} onClick={() => setDetailRB(b)}>
                  <span><strong>{b.name}</strong><small>№{b.room} · {categoryById(b.category)?.title || b.category}</small></span>
                  <span>{fmtDateHB(b.check_in)} → {fmtDateHB(b.check_out)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {hotelTab === 'bookings' && <HotelBookings roomBookings={roomBookings} onSelect={setDetailRB} />}
      {hotelTab === 'history' && <HotelBookings roomBookings={roomBookings} onSelect={setDetailRB} mode="history" />}

      {hotelTab === 'closures' && <div className={styles.closures}><Closures kind="rooms" onToast={onToast} onChanged={loadRoomClosures} /></div>}

      {hotelTab === 'reports' && (
        <div style={{ animation: 'fadeUp .4s ease' }}>
          {reportsUnlocked ? (
            <RevenueReport
              title="Звіт · Готель"
              items={roomBookings.map((b) => ({ amount: b.amount || 0, dateKey: b.check_in }))}
            />
          ) : (
            <ReportsGate onUnlock={onUnlockReports} />
          )}
        </div>
      )}

      {hotelTab === 'calendar' && closureState === 'loading' && (
        <div className={styles.empty} role="status">Завантажуємо календар…</div>
      )}
      {hotelTab === 'calendar' && closureState === 'error' && (
        <div className={styles.empty} role="alert">
          Не вдалося перевірити закриті дати.
          <button onClick={loadRoomClosures} style={ghostBtn}>Повторити</button>
        </div>
      )}
      {hotelTab === 'calendar' && closureState === 'ready' && (
        <div style={{ animation: 'fadeUp .3s ease' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ fontWeight: 600, fontSize: 21, margin: 0 }}>Календар зайнятості</h2>
              <p style={{ color: 'var(--muted)', margin: '2px 0 0', fontSize: 13 }}>
                {fmtDateHB(days[0])} → {fmtDateHB(days[days.length - 1])}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                onClick={() => {
                  setHMulti((v) => !v);
                  setHSel([]);
                }}
                style={{
                  ...ghostBtn,
                  padding: '8px 16px',
                  fontSize: 13,
                  background: hMulti ? 'var(--ink)' : 'var(--surface)',
                  color: hMulti ? 'var(--paper)' : 'var(--ink)',
                  borderColor: hMulti ? 'var(--ink)' : 'var(--line)',
                }}
              >
                {hMulti ? `Вийти з вибору (${hSel.length})` : 'Обрати кілька'}
              </button>
              {hMulti && (
                <span style={{ alignSelf: 'center', fontSize: 12, color: 'var(--muted)' }}>
                  Проведіть мишею по клітинках
                </span>
              )}
              {hMulti && hSel.length > 0 && (
                <button
                  onClick={() =>
                    closeCells(hSel.map((k) => ({ room: Number(k.split('|')[0]), date: k.split('|')[1] })))
                  }
                  disabled={hBusy}
                  style={{ ...ghostBtn, padding: '8px 16px', fontSize: 13, background: 'var(--danger)', borderColor: 'var(--dangerLine)', color: 'var(--dangerText)' }}
                >
                  {hBusy ? '…' : 'Закрити обрані'}
                </button>
              )}
              <button onClick={() => setCalStart(addDays(calStart, -CAL_DAYS))} style={{ ...ghostBtn, padding: '8px 16px', fontSize: 13 }}>← Раніше</button>
              <button onClick={() => setCalStart(today)} style={{ ...ghostBtn, padding: '8px 16px', fontSize: 13 }}>Сьогодні</button>
              <button onClick={() => setCalStart(addDays(calStart, CAL_DAYS))} style={{ ...ghostBtn, padding: '8px 16px', fontSize: 13 }}>Пізніше →</button>
            </div>
          </div>

          <div className={styles.roomCalendar} data-select={hMulti}>
            <div style={{ minWidth: 140 + CAL_DAYS * 46, userSelect: hMulti ? 'none' : undefined }}>
              {/* Заголовок днів */}
              <div style={{ display: 'grid', gridTemplateColumns: `140px repeat(${CAL_DAYS}, 1fr)`, borderBottom: '1px solid var(--line)', position: 'sticky', top: 0, zIndex: 2, background: 'var(--soft)' }}>
                <div style={{ padding: '10px 12px', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)' }}>Номер</div>
                {days.map((d) => {
                  const dt = new Date(d + 'T00:00:00');
                  const isToday = d === today;
                  const wend = dt.getDay() === 0 || dt.getDay() === 6;
                  return (
                    <div key={d} style={{ padding: '8px 2px', textAlign: 'center', borderLeft: '1px solid var(--line)', background: isToday ? 'var(--ink)' : wend ? 'var(--soft)' : 'transparent' }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: isToday ? 'var(--paper)' : 'var(--ink)' }}>{dt.getDate()}</div>
                      <div style={{ fontSize: 10, color: isToday ? 'var(--paper)' : 'var(--muted)' }}>{WD_HB[dt.getDay()]}</div>
                    </div>
                  );
                })}
              </div>

              {/* Рядки номерів */}
              {ALL_ROOMS.map((room) => {
                const cat = ROOM_TO_CATEGORY[room];
                return (
                  <div key={room} style={{ display: 'grid', gridTemplateColumns: `140px repeat(${CAL_DAYS}, 1fr)`, borderBottom: '1px solid var(--line)' }}>
                    <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                      <span style={{ fontWeight: 600, fontSize: 15 }}>№{room}</span>
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.1 }}>{cat?.title || ''}</span>
                    </div>
                    {days.map((d) => {
                      const b = bookingAt(room, d);
                      const closed = !b && Boolean(roomClosedAt(room, d));
                      const isStart = b && b.check_in === d;
                      const isToday = d === today;
                      return (
                        <button
                          key={d}
                          aria-label={`№${room} · ${fmtDateHB(d)} · ${b?.name || (closed ? 'Закрито' : 'Вільно')}`}
                          aria-pressed={hMulti ? hSel.includes(`${room}|${d}`) : undefined}
                          onMouseDown={() => {
                            if (!hMulti || b) return;
                            setHDrag({ room, date: d });
                            setHSel([`${room}|${d}`]);
                          }}
                          onMouseEnter={() => {
                            if (hMulti && hDrag) selectRange(hDrag, { room, date: d }, days);
                          }}
                          onTouchStart={() => {
                            if (!hMulti || b) return;
                            setHDrag({ room, date: d });
                            setHSel([`${room}|${d}`]);
                          }}
                          onTouchMove={(e) => {
                            if (!hMulti || !hDrag) return;
                            const t = e.touches[0];
                            const el = document.elementFromPoint(t.clientX, t.clientY) as HTMLElement | null;
                            const cell = el?.closest('[data-cell]') as HTMLElement | null;
                            const key = cell?.dataset.cell;
                            if (!key) return;
                            const [rr, dd] = key.split('|');
                            selectRange(hDrag, { room: Number(rr), date: dd }, days);
                          }}
                          data-cell={`${room}|${d}`}
                          onClick={event => {
                            if (b) {
                              setDetailRB(b);
                              return;
                            }
                            if (hMulti) {
                              if (event.detail === 0) {
                                const key = `${room}|${d}`;
                                setHSel(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
                              }
                              return;
                            }
                            setHCell({ room, date: d });
                          }}
                          title={
                            b
                              ? `${b.code} · ${b.name} · натисніть для деталей`
                              : closed
                              ? 'Закрито · натисніть, щоб відкрити'
                              : hMulti
                              ? 'Натисніть, щоб обрати'
                              : 'Натисніть: забронювати або закрити'
                          }
                          style={{
                            borderLeft: '1px solid var(--line)',
                            borderBottom: '1px solid var(--line)',
                            background: b
                              ? 'var(--booked)'
                              : hSel.includes(`${room}|${d}`)
                              ? 'var(--soft)'
                              : closed
                              ? 'var(--closed)'
                              : isToday
                              ? 'var(--soft)'
                              : 'var(--surface)',
                            backgroundImage:
                              closed
                                ? "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40' preserveAspectRatio='none'%3E%3Cline x1='0' y1='40' x2='40' y2='0' stroke='%23D98026' stroke-width='2.5' stroke-dasharray='5 4'/%3E%3C/svg%3E\")"
                                : undefined,
                            backgroundSize: closed ? '100% 100%' : undefined,
                            boxShadow: hSel.includes(`${room}|${d}`) ? 'inset 0 0 0 2px var(--ink)' : undefined,
                            minHeight: 40,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 9,
                            color: 'var(--bookedText)',
                            overflow: 'hidden',
                            whiteSpace: 'nowrap',
                            cursor: 'pointer',
                          }}
                        >
                          {isStart ? (
                            <span>{b!.name.split(' ')[0]}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 18, marginTop: 14, fontSize: 12, color: 'var(--muted)', flexWrap: 'wrap' }}>
            <span className={styles.key}><i style={{ background: 'var(--booked)' }} />Зайнято</span>
            <span className={styles.key}><i style={{ background: 'var(--closed)' }} />Закрито</span>
            <span className={styles.key}><i style={{ background: 'var(--soft)' }} />Сьогодні</span>
            <span className={styles.key}><i style={{ background: 'var(--surface)' }} />Вільно</span>
          </div>
        </div>
      )}

      {hCell && (() => {
        const { room, date } = hCell;
        const closed = Boolean(roomClosedAt(room, date));
        const cat = ROOM_TO_CATEGORY[room];
        const btn = {
          width: '100%',
          padding: '14px 18px',
          borderRadius: 12,
          border: '1px solid var(--line)',
          background: 'var(--surface)',
          fontFamily: 'inherit',
          fontSize: 15,
          fontWeight: 600,
          cursor: 'pointer',
          textAlign: 'left' as const,
        };

        const submit = async () => {
          if (!hForm.name.trim()) {
            onToast('Вкажіть імʼя гостя.');
            return;
          }
          setHBusy(true);
          try {
            const checkOut = addDays(date, Math.max(1, hForm.nights));
            const r = await fetch('/api/rooms/bookings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: hForm.name.trim(),
                phone: hForm.phone.trim(),
                room,
                category: cat?.id,
                checkIn: date,
                checkOut,
                guests: hForm.guests,
                extraBed: hForm.extraBed,
                paid: hForm.paid,
              }),
            });
            const j = await r.json();
            if (!r.ok || !j.ok) {
              onToast(j.message || 'Не вдалося створити бронювання.');
              setHBusy(false);
              return;
            }
            onToast(`Бронювання ${j.booking.code} створено`);
            setHCell(null);
            setHForm({ open: false, name: '', phone: '', nights: 1, guests: 2, extraBed: false, paid: true });
            onChanged();
          } catch {
            onToast('Помилка мережі.');
          } finally {
            setHBusy(false);
          }
        };

        return (
          <Modal
            title={`№${room} · ${fmtDateHB(date)}`}
            subtitle={closed ? 'Номер закритий на цю дату' : cat?.title || ''}
            onClose={() => {
              setHCell(null);
              setHForm((p) => ({ ...p, open: false }));
            }}
          >
            {closed ? (
              <button
                onClick={() => reopenCell(room, date)}
                disabled={hBusy}
                style={{ ...btn, background: 'var(--booked)', borderColor: 'var(--bookedLine)', color: 'var(--bookedText)' }}
              >
                {hBusy ? '…' : 'Відкрити номер'}
                <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                  Знову приймати бронювання на цю дату
                </div>
              </button>
            ) : hForm.open ? (
              <div style={{ display: 'grid', gap: 12 }}>
                <input
                  placeholder="Імʼя гостя"
                  value={hForm.name}
                  onChange={(e) => setHForm((p) => ({ ...p, name: e.target.value }))}
                  style={fieldStyle}
                />
                <input
                  placeholder="Телефон (необовʼязково)"
                  value={hForm.phone}
                  onChange={(e) => setHForm((p) => ({ ...p, phone: e.target.value }))}
                  style={fieldStyle}
                />
                <div style={{ display: 'flex', gap: 12 }}>
                  <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
                    Ночей
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={hForm.nights}
                      onChange={(e) => setHForm((p) => ({ ...p, nights: Number(e.target.value) }))}
                      style={{ ...fieldStyle, marginTop: 4 }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: 13, color: 'var(--muted)' }}>
                    Гостей
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={hForm.guests}
                      onChange={(e) => setHForm((p) => ({ ...p, guests: Number(e.target.value) }))}
                      style={{ ...fieldStyle, marginTop: 4 }}
                    />
                  </label>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={hForm.extraBed}
                    onChange={(e) => setHForm((p) => ({ ...p, extraBed: e.target.checked }))}
                  />
                  Додаткове ліжко
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  {([[true, 'Оплачено'], [false, 'Не оплачено']] as const).map(([v, label]) => (
                    <button
                      key={String(v)}
                      type="button"
                      onClick={() => setHForm((p) => ({ ...p, paid: v }))}
                      style={{
                        ...ghostBtn,
                        flex: 1,
                        padding: '10px 12px',
                        fontSize: 13,
                        background: hForm.paid === v ? (v ? 'var(--booked)' : 'var(--closed)') : 'var(--surface)',
                        borderColor: hForm.paid === v ? (v ? 'var(--bookedLine)' : 'var(--closedLine)') : 'var(--line)',
                        color: hForm.paid === v ? (v ? 'var(--bookedText)' : 'var(--closedText)') : 'var(--muted)',
                        fontWeight: hForm.paid === v ? 700 : 500,
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Виїзд: {fmtDateHB(addDays(date, Math.max(1, hForm.nights)))}
                </div>
                <button onClick={submit} disabled={hBusy} style={{ ...primaryBtnFull, opacity: hBusy ? 0.6 : 1 }}>
                  {hBusy ? 'Створюю…' : 'Створити бронювання'}
                </button>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                <button onClick={() => setHForm((p) => ({ ...p, open: true }))} style={btn}>
                  Ручне бронювання
                  <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                    Оформити гостя в цей номер із цієї дати
                  </div>
                </button>
                <button
                  onClick={() => closeCells([{ room, date }])}
                  disabled={hBusy}
                  style={{ ...btn, background: 'var(--danger)', borderColor: 'var(--dangerLine)', color: 'var(--dangerText)' }}
                >
                  {hBusy ? '…' : 'Закрити номер'}
                  <div style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                    Сайт не прийматиме бронювання цього номера на цю дату
                  </div>
                </button>
              </div>
            )}
          </Modal>
        );
      })()}

      {detailRB && (
        <RoomBookingDetail b={detailRB} onClose={() => setDetailRB(null)} onSaved={onChanged} onToast={onToast} />
      )}
    </div>
  );
}
