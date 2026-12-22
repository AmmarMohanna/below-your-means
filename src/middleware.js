import { getCloudflareContext } from '@opennextjs/cloudflare/cloudflare-context';
import { NextResponse } from 'next/server';
import { verifySessionValue } from './lib/session';

// API routes verify their own sessions and return JSON with status 401.
export async function middleware(request) {
  const revision = process.env.PASSWORD_SELF_SERVICE === '1'
    ? getCloudflareContext().env.INSTANCE_PASSWORD.revision
    : undefined;
  const valid = await verifySessionValue(request.cookies.get('bym_session')?.value, revision);
  const login = request.nextUrl.pathname === '/login';
  if (!valid && !login) return NextResponse.redirect(new URL('/login', request.url));
  if (valid && login) return NextResponse.redirect(new URL('/dashboard', request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api/|_next/|icons/|.*\\..*).*)'],
};
