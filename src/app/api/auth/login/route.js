import { NextResponse } from 'next/server';
import { verifyPassword, createSessionValue, getSessionCookieConfig } from '@/lib/auth';

export async function POST(request) {
  try {
    const { password } = await request.json();
    
    if (!(await verifyPassword(password))) {
      return NextResponse.json(
        { error: 'Invalid password' },
        { status: 401 }
      );
    }

    const sessionValue = await createSessionValue();
    const cookieConfig = getSessionCookieConfig(sessionValue);
    
    const response = NextResponse.json({ success: true, paymentAccounts: true });
    response.cookies.set(cookieConfig);
    
    return response;
  } catch (error) {
    console.error('Login error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
