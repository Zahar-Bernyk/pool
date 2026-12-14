'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import styles from './login.module.css';

export default function LoginPage() {
  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <div className={styles.mark} aria-hidden="true">
          <svg viewBox="0 0 32 32" width="40" height="40" fill="none">
            <path d="M4 25V7h1.4L16 21 26.6 7H28v18" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h1>Підгорецький Маєток</h1>
        <p>Вхід для персоналу</p>
        <Suspense fallback={<p>Завантаження…</p>}>
          <LoginInner />
        </Suspense>
        <a href="/booking">Повернутися до бронювання</a>
      </section>
    </main>
  );
}

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    setErr('');
    if (!name.trim() || !email.trim() || !password) {
      setErr('Заповніть усі поля.');
      return;
    }
    setBusy(true);
    try {
      const supabase = createClient();
      const raw = email.trim();
      const loginEmail = raw.includes('@') ? raw : `${raw}@pidgoretskyymaietok.com`;
      const { error } = await supabase.auth.signInWithPassword({ email: loginEmail, password });
      if (error) {
        setErr('Перевірте логін і пароль.');
        setBusy(false);
        return;
      }
      // Recording a successful sign-in must not block access if logging fails.
      try {
        await supabase.from('login_log').insert({ name: name.trim() });
      } catch {
        // The session is already active.
      }
      const path = params.get('next') === '/admin/live' ? '/admin/live' : '/admin';
      const route = new URLSearchParams();
      for (const key of ['view', 'day', 'hotel']) {
        const value = params.get(key);
        if (value) route.set(key, value);
      }
      router.replace(route.size ? `${path}?${route}` : path);
      router.refresh();
    } catch {
      setBusy(false);
      setErr('Не вдалося увійти. Перевірте з’єднання та спробуйте ще раз.');
    }
  };

  return (
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
      <label>
        Ім’я та прізвище
        <input value={name} onChange={event => setName(event.target.value)} name="name" autoComplete="name" placeholder="Ваше ім’я та прізвище" required />
      </label>
      <label>
        Логін або пошта
        <input value={email} onChange={event => setEmail(event.target.value)} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Робочий логін" required />
      </label>
      <label>
        Пароль
        <input value={password} onChange={event => setPassword(event.target.value)} name="password" type="password" autoComplete="current-password" required />
      </label>
      {err && <div role="alert">{err}</div>}
      <button type="submit" disabled={busy}>{busy ? 'Вхід…' : 'Увійти'}</button>
    </form>
  );
}
