import { getTodayBeirut } from './date.js';

export const MAX_DESCRIPTION_LENGTH = 500;
export const EXPENSE_GROUPS = ['usual', 'luxury', 'charity'];
export const EXPENSE_GROUP_LABELS = { usual: 'Usual', luxury: 'Luxury', charity: 'Charity' };

export function getExpenseGroup(transaction) {
  if (transaction.type !== 'expense' || transaction.scope === 'business') return null;
  return transaction.expense_group || 'usual';
}

export function capitalizeDescription(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/^(\s*)(\p{L})/u, (_, spacing, letter) => spacing + letter.toUpperCase());
}

export function getDefaultCategory(type, scope) {
  if (type === 'income') return 'Income';
  return scope === 'business' ? 'Business' : 'Other';
}

export function isValidEntryDate(value, today = getTodayBeirut()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > today) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateEntryFields(draft, { requireDescription = true, today = getTodayBeirut() } = {}) {
  const errors = {};
  const value = draft || {};
  if (!['income', 'expense'].includes(value.type)) errors.type = 'Choose Income or Expense.';
  if (!['personal', 'business'].includes(value.scope)) errors.scope = 'Choose Personal or Business.';
  if (value.type === 'expense' && value.scope === 'personal' && value.expense_group !== undefined && !EXPENSE_GROUPS.includes(value.expense_group)) {
    errors.expense_group = 'Choose Usual, Luxury, or Charity.';
  }
  if (value.account_id != null && (!Number.isSafeInteger(value.account_id) || value.account_id <= 0)) {
    errors.account_id = 'Choose a valid payment account.';
  }
  const numeric = typeof value.amount === 'number' || (typeof value.amount === 'string' && /^\d+(?:\.\d+)?$/.test(value.amount.trim()));
  const amount = numeric ? Number(value.amount) : NaN;
  if (!Number.isFinite(amount) || amount < 0.01 || amount > Number.MAX_SAFE_INTEGER / 100 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) {
    errors.amount = 'Enter a positive USD amount with up to 2 decimal places.';
  }
  if (value.currency !== undefined && value.currency !== 'USD') errors.currency = 'Enter the amount in USD; currencies are not converted.';
  if (typeof value.description !== 'string' || (requireDescription && !value.description.trim()) || value.description.length > MAX_DESCRIPTION_LENGTH) {
    errors.description = `Enter ${requireDescription ? 'a description of ' : ''}up to ${MAX_DESCRIPTION_LENGTH} characters.`;
  }
  if (!isValidEntryDate(value.date, today)) errors.date = 'Choose a valid date on or before today in Beirut.';
  return errors;
}

export function buildTransactionPayload(draft, options = {}) {
  const description = capitalizeDescription(draft?.description);
  const errors = validateEntryFields({ ...draft, description }, options);
  if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
  return {
    ...(draft.account_id != null && { account_id: draft.account_id }),
    amount: Number(draft.amount),
    category: getDefaultCategory(draft.type, draft.scope),
    type: draft.type,
    scope: draft.scope,
    expense_group: draft.type === 'expense' && draft.scope === 'personal' ? draft.expense_group ?? 'usual' : null,
    notes: description.trim(),
    date: draft.date,
    created_at: new Date().toISOString().replace('T', ' ').replace('Z', ''),
  };
}
