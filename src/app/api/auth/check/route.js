import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';

export async function GET() {
  const authenticated = await isAuthenticated();
  return NextResponse.json({ authenticated, passwordChange: authenticated && process.env.PASSWORD_SELF_SERVICE === '1' });
}

