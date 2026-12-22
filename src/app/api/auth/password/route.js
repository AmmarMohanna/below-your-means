import { NextResponse } from 'next/server';
import { getSessionCookieConfig, isAuthenticated, passwordEnvironment } from '@/lib/auth';
import { changeCredential } from '@/lib/instance-password';
import { createSessionValue } from '@/lib/session';

export async function POST(request) {
  const env = passwordEnvironment();
  if (!env) return NextResponse.json({ error: 'Unavailable.' }, { status: 404 });
  if (request.headers.get('origin') !== env.INSTANCE_ORIGIN ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      !await isAuthenticated()) {
    return NextResponse.json({ error: 'Sign in again.' }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const result = await changeCredential(env, body?.currentPassword, body?.newPassword);
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });

  const response = NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
  response.cookies.set(getSessionCookieConfig(await createSessionValue(result.revision)));
  return response;
}
