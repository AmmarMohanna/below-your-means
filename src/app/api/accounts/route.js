import { NextResponse } from 'next/server';
import { isAuthenticated } from '@/lib/auth';
import { buildAccountSeriesPlan, createAccountsPost, hasRepeatSchedule, isValidPayableExpenseGroup, isValidPayableScope, validateExpectedPlan } from '@/lib/account-series';
import { updateAccountSeries } from '@/lib/account-series-edit';
import { MAX_REPEAT_ENTRIES } from '@/lib/monthly-series';
import {
  getDb,
  getAllCurrentMoney,
  addCurrentMoney,
  updateCurrentMoney,
  deleteCurrentMoney,
  getAllExpectedMoney,
  addExpectedMoney,
  addAccountSeries,
  updateExpectedMoney,
  deleteExpectedMoney,
  getAllPayables,
  addPayable,
  updatePayable,
  deletePayable,
  getAllRecurring,
  addRecurring,
  updateRecurring,
  deleteRecurring,
  getAllProjects,
  addProject,
  updateProject,
  deleteProject,
  shiftProject,
  shiftDatedAccountItem,
  completeExpectedMoney,
  completePayable,
} from '@/lib/db';

// GET all data for all tables
export async function GET() {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const currentMoney = await getAllCurrentMoney();
    const projects = await getAllProjects();
    const expectedMoney = await getAllExpectedMoney();
    const payables = await getAllPayables();
    const recurring = await getAllRecurring();

    return NextResponse.json({
      currentMoney,
      projects,
      expectedMoney,
      payables,
      recurring,
    });
  } catch (error) {
    console.error('Error fetching accounts:', error);
    return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
  }
}

// POST - add new item to any table
export const POST = createAccountsPost({
  isAuthenticated, addAccountSeries, addCurrentMoney, addExpectedMoney, addPayable, addRecurring, addProject,
});

// PUT - update item in any table
export async function PUT(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { action, table, id, ...data } = body;

    if (action === 'edit_series') {
      const { series_id, series_item_ids } = data;
      if (!['expectedMoney', 'payables'].includes(table)
        || typeof series_id !== 'string' || !/^[a-zA-Z0-9:_-]{1,80}$/.test(series_id)
        || !Array.isArray(series_item_ids) || !series_item_ids.length || series_item_ids.length > MAX_REPEAT_ENTRIES
        || series_item_ids.some((itemId) => !Number.isSafeInteger(itemId) || itemId < 1)
        || new Set(series_item_ids).size !== series_item_ids.length) {
        return NextResponse.json({ error: 'Choose a valid series.' }, { status: 400 });
      }
      let plan;
      try {
        plan = buildAccountSeriesPlan(table, data, { keepDates: !hasRepeatSchedule(data) });
      } catch (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      const result = await updateAccountSeries(getDb(), series_id, plan, series_item_ids);
      if (!result) return NextResponse.json({ error: 'No remaining entries in this series.' }, { status: 404 });
      if (result.conflict) return NextResponse.json({ error: result.conflict }, { status: 409 });
      return NextResponse.json({
        success: true,
        updated_count: result.updatedCount,
        created_count: result.createdCount,
        removed_count: result.removedCount,
      });
    }

    if (hasRepeatSchedule(data)) {
      return NextResponse.json({ error: 'Repeat is available when adding a new entry only.' }, { status: 400 });
    }
    if (table === 'payables' && !isValidPayableExpenseGroup(data.expense_group)) {
      return NextResponse.json({ error: 'Choose Usual, Luxury, or Charity.' }, { status: 400 });
    }
    if (table === 'payables' && !isValidPayableScope(data.scope)) {
      return NextResponse.json({ error: 'Choose Personal or Business.' }, { status: 400 });
    }

    const normalizedData = table === 'expectedMoney' ? validateExpectedPlan(data) : data;
    if (!normalizedData) {
      return NextResponse.json(
        { error: 'Planned savings must be between zero and the expected amount' },
        { status: 400 }
      );
    }

    switch (table) {
      case 'currentMoney':
        await updateCurrentMoney(id, normalizedData);
        break;
      case 'expectedMoney':
        await updateExpectedMoney(id, normalizedData);
        break;
      case 'payables':
        await updatePayable(id, normalizedData);
        break;
      case 'recurring':
        await updateRecurring(id, normalizedData);
        break;
      case 'projects':
        await updateProject(id, normalizedData);
        break;
      default:
        return NextResponse.json({ error: 'Invalid table' }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error updating item:', error);
    return NextResponse.json({ error: 'Failed to update item' }, { status: 500 });
  }
}

// DELETE - delete item from any table
export async function DELETE(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const table = searchParams.get('table');
    const id = searchParams.get('id');

    if (!table || !id) {
      return NextResponse.json({ error: 'Missing table or id' }, { status: 400 });
    }

    switch (table) {
      case 'currentMoney':
        await deleteCurrentMoney(id);
        break;
      case 'expectedMoney':
        await deleteExpectedMoney(id);
        break;
      case 'payables':
        await deletePayable(id);
        break;
      case 'recurring':
        await deleteRecurring(id);
        break;
      case 'projects':
        await deleteProject(id);
        break;
      default:
        return NextResponse.json({ error: 'Invalid table' }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting item:', error);
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 });
  }
}

// PATCH - shift dated account items earlier/later
export async function PATCH(request) {
  if (!(await isAuthenticated())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { action, table, id, direction, date, scope, account_id } = await request.json();

    if (!table || !id) {
      return NextResponse.json({ error: 'Missing table or id' }, { status: 400 });
    }

    if (action === 'complete') {
      if (account_id != null && (!Number.isSafeInteger(account_id) || account_id <= 0)) {
        return NextResponse.json({ error: 'Choose a valid payment account.' }, { status: 400 });
      }
      switch (table) {
        case 'expectedMoney':
          await completeExpectedMoney(Number(id), { date, scope, account_id });
          break;
        case 'payables':
          await completePayable(Number(id), { date, scope, account_id });
          break;
        default:
          return NextResponse.json({ error: 'Invalid completion table' }, { status: 400 });
      }

      return NextResponse.json({ success: true });
    }

    if (!direction) {
      return NextResponse.json({ error: 'Missing table, id, or direction' }, { status: 400 });
    }

    if (table === 'projects') {
      await shiftProject(Number(id), direction);
    } else {
      await shiftDatedAccountItem(table, Number(id), direction);
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error shifting dated item:', error);
    const isValidationError = /not found/i.test(error.message);
    return NextResponse.json(
      { error: error.message || 'Failed to update item' },
      { status: isValidationError ? 400 : 500 }
    );
  }
}
