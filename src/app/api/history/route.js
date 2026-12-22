import { NextResponse } from 'next/server';

import { isAuthenticated } from '@/lib/auth';
import { getRecentAuditEntries, undoAuditEntry } from '@/lib/db';

export async function GET(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const limit = searchParams.has('limit') ? Number(searchParams.get('limit')) : 20;
    const before = searchParams.has('before') ? Number(searchParams.get('before')) : null;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
      || (before !== null && (!Number.isSafeInteger(before) || before < 1))) {
      return NextResponse.json({ error: 'Invalid history page' }, { status: 400 });
    }
    const entries = await getRecentAuditEntries(limit, before);
    return NextResponse.json(entries, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching history:', error);
    return NextResponse.json({ error: 'Failed to fetch history' }, { status: 500 });
  }
}

export async function POST(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = await request.json().catch(() => null);
    const input = payload?.auditId;
    const auditId = Number(input);
    if (!['number', 'string'].includes(typeof input) || !Number.isSafeInteger(auditId) || auditId < 1) {
      return NextResponse.json({ error: 'Invalid auditId' }, { status: 400 });
    }

    const result = await undoAuditEntry(auditId);
    if (result.conflict) {
      return NextResponse.json({ error: result.conflict }, { status: 409 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error undoing history item:', error);
    return NextResponse.json({ error: 'Failed to undo change' }, { status: 500 });
  }
}
