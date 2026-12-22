import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { entryFeed, feedParams } from '@/lib/entry-feed';
import { createTransactionPost } from '@/lib/transaction-post';
import {
  getDb,
  getAllTransactions,
  addTransaction,
  getTransactionsByDateRange,
  bulkDeleteTransactions,
} from '@/lib/db';

export async function GET(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.has('view')) {
      const params = feedParams(searchParams);
      if (!params) return NextResponse.json({ error: 'Invalid entry range.' }, { status: 400 });
      return NextResponse.json(await entryFeed(getDb(), params), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    let transactions;
    if (startDate && endDate) {
      transactions = await getTransactionsByDateRange(startDate, endDate);
    } else {
      transactions = await getAllTransactions();
    }

    return NextResponse.json(transactions);
  } catch (error) {
    console.error('Error fetching transactions:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const POST = createTransactionPost({ isAuthenticated, addTransaction });

export async function PATCH(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { action, ids } = await request.json();

    if (action !== 'bulkDelete' || !Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'Invalid bulk action' }, { status: 400 });
    }

    await bulkDeleteTransactions(ids.map((id) => Number(id)).filter(Boolean));
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error applying bulk transaction action:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
