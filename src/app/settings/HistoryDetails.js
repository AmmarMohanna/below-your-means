import { HIDDEN_AMOUNT, useMoneyVisibility } from "@/components/MoneyVisibility";
import { formatDisplayDate, isValidDateOnly } from "@/lib/date";
import { REPEAT_FREQUENCIES } from "@/lib/monthly-series";

import styles from "./settings.module.css";

const historyLabels = {
  transactions: "Entry",
  current_money: "Current money",
  expected_money: "Expected income",
  payables: "Payable",
  recurring: "Recurring payment",
  projects: "Project",
  long_term_savings: "Current savings",
  savings_plan: "Savings goal",
  savings_plan_items: "Savings plan amount",
  metals: "Metal holdings",
  prayers: "Prayer and fasting counters",
  gym_payments: "Training payment",
  gym_sessions: "Training day",
  reminders: "Reminder",
};

const actionLabels = { create: "Added", update: "Updated", delete: "Deleted" };
const fieldLabels = {
  source: "Source", target: "Pay to", location: "Location", title: "Title", description: "Description",
  amount: "Amount", planned_save_amount: "Planned savings", estimated_amount: "Estimated amount", target_amount: "Target amount",
  date: "Date", expected_date: "Expected date", pay_date: "Due date", last_paid_date: "Last paid", target_date: "Target date", planned_date: "Planned date",
  type: "Type", category: "Category", scope: "Scope", expense_group: "Expense type", notes: "Notes",
  series_frequency: "Frequency",
  expected_money_id: "Linked to expected income", cash_savings_amount: "Cash savings", cash_savings_locations: "Cash savings by location",
  aub_pension_amount: "AUB pension", gold_24k_grams: "Gold 24K (g)", gold_21k_grams: "Gold 21K (g)", silver_kg: "Silver (kg)",
  gold_24k_price_per_gram: "Gold 24K price per gram", gold_21k_price_per_gram: "Gold 21K price per gram", silver_price_per_kg: "Silver price per kilogram",
  soboh: "Soboh", dohor: "Dohor", aaser: "Aaser", maghreb: "Maghreb", ishaa: "Ishaa", ayaat: "Ayaat", fasting: "Fasting",
  sessions: "Sessions", interval_hours: "Interval (hours)", next_due_at: "Next due", last_done_at: "Last done", is_active: "Status",
};

const moneyFields = new Set([
  "amount", "planned_save_amount", "estimated_amount", "target_amount", "cash_savings_amount", "aub_pension_amount",
  "gold_24k_price_per_gram", "gold_21k_price_per_gram", "silver_price_per_kg",
]);
const metalWeights = new Set(["gold_24k_grams", "gold_21k_grams", "silver_kg"]);
const choices = new Set(["type", "scope", "expense_group"]);
const moneyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const timestampFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Beirut" });

function tableLabel(table) {
  return historyLabels[table] || table.replaceAll("_", " ");
}

export function formatHistoryTitle(entry) {
  if (entry.operation === "bulk_delete") return entry.item_count === 1 ? "Selected entry" : "Selected entries";

  const record = entry.after || entry.before || {};
  switch (entry.table_name) {
    case "transactions": return record.notes || record.category || "Entry";
    case "current_money": return record.location || "Current money";
    case "expected_money":
    case "payables": return record.source || "Scheduled item";
    case "recurring": return record.target || "Recurring payment";
    case "projects": return record.description || "Project";
    case "savings_plan_items": return record.source || "Savings plan amount";
    case "gym_payments":
    case "gym_sessions": return record.notes || record.date || tableLabel(entry.table_name);
    case "reminders": return record.title || "Reminder";
    default: return tableLabel(entry.table_name);
  }
}

export function formatHistoryMeta(entry) {
  const action = { completion: "Completed", reorder: "Reordered" }[entry.operation] || actionLabels[entry.action] || entry.action;
  const label = tableLabel(entry.table_name);
  if (entry.series_count) {
    const frequency = REPEAT_FREQUENCIES.find(({ id }) => id === (entry.after?.frequency ?? "monthly"));
    return `${action} • ${label} series (${entry.series_count} ${entry.series_count === 1 ? "item" : "items"})${frequency ? ` • ${frequency.label}` : ""}`;
  }
  if (entry.operation === "bulk_delete") return `${action} • ${entry.item_count} ${entry.item_count === 1 ? "entry" : "entries"}`;
  const count = entry.item_count > 1 ? ` (${entry.item_count} changes)` : "";
  return `${action} • ${label}${count}`;
}

function formatCashLocations(value, amountsHidden) {
  let locations;
  try { locations = typeof value === "string" ? JSON.parse(value) : value; }
  catch { return "Unavailable"; }
  if (!Array.isArray(locations)) return "Unavailable";
  if (!locations.length) return "None";
  return locations.map((row) => {
    if (typeof row?.location !== "string" || !Number.isFinite(row.amount)) return "Unavailable";
    return `${row.location} (${amountsHidden ? HIDDEN_AMOUNT : moneyFormat.format(row.amount)})`;
  }).join(", ");
}

function formatValue(field, value, amountsHidden) {
  if (field === "expected_money_id") return value ? "Yes" : "No";
  if (value === null || value === undefined || value === "") return "None";
  if (field === "series_frequency") return REPEAT_FREQUENCIES.find(({ id }) => id === value)?.label ?? value;
  if (moneyFields.has(field)) return amountsHidden ? HIDDEN_AMOUNT : moneyFormat.format(value);
  if (metalWeights.has(field) && amountsHidden) return HIDDEN_AMOUNT;
  if (field === "cash_savings_locations") return formatCashLocations(value, amountsHidden);
  if (field === "is_active") return value ? "Active" : "Paused";
  if ((field === "date" || field.endsWith("_date")) && isValidDateOnly(value)) {
    return formatDisplayDate(value, { day: "numeric", month: "short", year: "numeric" });
  }
  if (field === "next_due_at" || field === "last_done_at") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? timestampFormat.format(date) : "Unavailable";
  }
  if (choices.has(field) && typeof value === "string") return value[0].toUpperCase() + value.slice(1);
  return typeof value === "object" ? "Unavailable" : String(value);
}

function getUndoDescription(entry) {
  if (entry.undone || entry.undoable === false) return null;
  if (entry.series_count) return "Undo removes the series and any linked savings amounts.";
  const operationDescription = {
    completion: "Undo restores the scheduled item and removes the recorded entry.",
    series_edit: "Undo restores the previous schedule and savings amounts.",
    reorder: ["expected_money", "payables"].includes(entry.table_name) ? "Undo restores the previous date." : "Undo restores the previous order.",
    bulk_delete: "Undo restores the deleted entries.",
    expected_change: "Undo reverses the listed changes.",
  }[entry.operation];
  return operationDescription || {
    create: "Undo removes this item.",
    update: "Undo restores the previous values.",
    delete: "Undo restores this item.",
  }[entry.action];
}

function HistoryChange({ change, grouped, amountsHidden }) {
  const { before, after } = change;
  const getValue = (row, field) => change.table_name === "payables" && field === "expense_group" && row?.scope === "business"
    ? null : row?.[field] ?? null;
  const fields = Object.keys(fieldLabels).filter((field) => getValue(before, field) !== getValue(after, field));
  const action = before && after ? "Updated" : before ? "Deleted" : "Added";
  const title = formatHistoryTitle(change);
  const label = tableLabel(change.table_name);

  return (
    <li className={styles.historyChange}>
      {grouped && <strong>{action} • {label}{title !== label ? ` • ${title}` : ""}</strong>}
      {fields.length ? (
        <table className={styles.historyFields}>
          <thead><tr><th scope="col">Field</th>{before && <th scope="col">Before</th>}{after && <th scope="col">After</th>}</tr></thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field}>
                <th scope="row">{fieldLabels[field]}</th>
                  {before && <td>{formatValue(field, getValue(before, field), amountsHidden)}</td>}
                  {after && <td>{formatValue(field, getValue(after, field), amountsHidden)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p>No field values were recorded.</p>}
    </li>
  );
}

function orderNames(rows, table) {
  const ordered = [...rows].sort((left, right) => {
    if (table === "projects" && left.sort_order !== right.sort_order) return left.sort_order - right.sort_order;
    return (right.created_at || "").localeCompare(left.created_at || "") || right.id - left.id;
  });
  return ordered.map((record) => ({ id: record.id, name: formatHistoryTitle({ table_name: table, after: record }) }));
}

export default function HistoryDetails({ entry }) {
  const { amountsHidden } = useMoneyVisibility();
  const grouped = Boolean(entry.changes?.length);
  const changes = grouped ? entry.changes : [entry];
  const isListReorder = entry.order_before?.length > 0 && entry.order_after?.length > 0;
  const undoDescription = getUndoDescription(entry);

  return (
    <div className={styles.historyDetail} id={`history-details-${entry.id}`}>
      {undoDescription && <p>{undoDescription}</p>}
      {isListReorder ? (
        <div className={styles.historyOrder}>
          {["before", "after"].map((side) => (
            <div key={side}>
              <strong>{side === "before" ? "Before" : "After"}</strong>
              <ol>{orderNames(entry[`order_${side}`], entry.table_name).map(({ id, name }) => <li key={id}>{name}</li>)}</ol>
            </div>
          ))}
        </div>
      ) : (
        <ul className={styles.historyChanges}>
          {changes.map((change, index) => (
            <HistoryChange key={index} change={change} grouped={grouped} amountsHidden={amountsHidden} />
          ))}
        </ul>
      )}
    </div>
  );
}
