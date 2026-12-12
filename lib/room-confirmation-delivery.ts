import 'server-only';
import { emailConfigured } from './email';
import { isValidEmail } from './email-check';
import { renderRoomConfirmation, type RoomConfirmation } from './room-confirmation-template';

export async function sendRoomConfirmation(booking: RoomConfirmation & { id: string; email: string }) {
  if (!emailConfigured() || !isValidEmail(booking.email)) return false;
  try {
    // Use the same immutable booking ID for all deliveries of this receipt.
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `room-booking-confirmation/${booking.id}`,
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [booking.email],
        ...renderRoomConfirmation(booking),
      }),
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (!response.ok) console.error('Room confirmation provider request failed', { status: response.status });
    return response.ok;
  } catch {
    console.error('Room confirmation provider request did not complete');
    return false;
  }
}
