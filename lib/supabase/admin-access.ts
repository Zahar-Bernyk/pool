import 'server-only';

export function isAdminEmail(email: string) {
  const allow = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  return allow.length === 0 || allow.includes(email.toLowerCase());
}
