import { NextResponse } from 'next/server';
import { getAdminEmail } from '@/lib/supabase/auth';
import { staffPushConfigured } from '@/lib/apns';

export const dynamic = 'force-dynamic';

// A diagnostic GET must never send a test notification to everyone.
export async function GET() {
  if (!await getAdminEmail()) return NextResponse.json({error:'Unauthorized'}, {status:401});
  return NextResponse.json({
    configured: staffPushConfigured(), sent: false,
    hint: 'Відкрийте сповіщення у PMaietok і надішліть тест на цей iPhone.',
  }, {headers:{'Cache-Control':'no-store'}});
}
