import { isAuthenticated } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { expenseSuggestions } from '@/lib/entry-feed';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/transaction-entry';

// Keep typed purchase descriptions out of URLs and request logs.
export async function POST(request) {
  if (!(await isAuthenticated())) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const prefix = typeof body?.prefix === 'string' ? body.prefix.trim() : '';
  if (!prefix || prefix.length > MAX_DESCRIPTION_LENGTH) return Response.json({ error: 'Invalid description.' }, { status: 400 });
  return Response.json(await expenseSuggestions(getDb(), prefix), { headers: { 'Cache-Control': 'private, no-store' } });
}
