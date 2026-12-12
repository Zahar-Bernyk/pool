# Online hotel booking confirmation

1. Apply `supabase/room-booking-confirmation-email.sql` on the existing hotel project before deploying the application. The migration does not change booking availability or historical records. It creates a server-only recipient and receipt table, plus an allocation wrapper that saves the address in the same transaction as the unpaid booking.
2. The production Vercel project needs `RESEND_API_KEY`, `EMAIL_FROM` (address on a verified Resend domain), both existing LiqPay keys, and the existing site URL. Do not publish the configured checkout with a test sender that only delivers to account owners. Missing payment or mail configuration prevents new online checkouts rather than producing fake confirmations.
3. A signed, matching LiqPay `success` on the existing active reservation marks it paid and sends the hotel confirmation. No email is sent for a failed, pending, test, manual, or late cancelled reservation. Guest messages and payment notifications use their existing separate channels. Staff can check unsuccessful deliveries via the confirmation table and provider logs.
4. A temporary delivery failure does not revert payment. The callback allows retry; the original receipt payload and the same provider idempotency key are reused within the provider’s deduplication window. Outside that window, reconcile with provider logs before manually following up to avoid duplicates.
5. Local test: `node scripts/test-room-confirmation.cjs`. It uses synthetic bookings and a mock provider. For a real delivery check, use a controlled recipient and a permitted test flow, not a real guest booking.

The pool checkout and the public booking switch are unchanged.
