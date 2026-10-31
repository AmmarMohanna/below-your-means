"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import BottomNav from "@/components/BottomNav";
import AppHeader from "@/components/AppHeader";
import AppIcon from "@/components/AppIcon";
import { HIDDEN_AMOUNT, useMoneyVisibility } from "@/components/MoneyVisibility";
import VoiceEntry from "@/components/VoiceEntry";
import { getTodayBeirut, isValidDateOnly } from "@/lib/date";
import { buildTransactionPayload, capitalizeDescription, MAX_DESCRIPTION_LENGTH } from "@/lib/transaction-entry";

import styles from "./dashboard.module.css";

const expenseGroupLabels = { usual: "Usual", luxury: "Luxury", charity: "Charity" };

function formatDisplayDate(date, includeYear = false) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "Asia/Beirut",
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "numeric" } : {}),
  });
}

function formatMonth(month) {
  return new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "Asia/Beirut", month: "long", year: "numeric",
  });
}

function compareTransactions(left, right) {
  if (left.created_at && right.created_at && left.created_at !== right.created_at) {
    return right.created_at.localeCompare(left.created_at);
  }
  return right.id - left.id;
}

function summarizeTransactions(transactions) {
  return transactions.reduce((summary, transaction) => {
    if (transaction.type === "income" || transaction.type === "expense") {
      summary[transaction.type] += Number(transaction.amount) || 0;
    }
    return summary;
  }, { income: 0, expense: 0 });
}

function displayMoney(value, fractionDigits = 0) {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value || 0);
}

export default function Dashboard() {
  const { amountsHidden } = useMoneyVisibility();
  const formatMoney = (...args) => amountsHidden ? HIDDEN_AMOUNT : displayMoney(...args);
  const router = useRouter();
  const [transactions, setTransactions] = useState([]);
  const [reminders, setReminders] = useState([]);
  const [selectedDate, setSelectedDate] = useState(() => getTodayBeirut());
  const [entriesView, setEntriesView] = useState("day");
  const [historyMonth, setHistoryMonth] = useState("");
  const [visibleHistoryDays, setVisibleHistoryDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState("expense");
  const [scope, setScope] = useState("personal");
  const [expenseGroup, setExpenseGroup] = useState("usual");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [manualSaveUncertain, setManualSaveUncertain] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [expandedTransactionIds, setExpandedTransactionIds] = useState([]);
  const manualSavingRef = useRef(false);
  const manualRequestRef = useRef(null);

  useEffect(() => () => manualRequestRef.current?.abort(), []);

  const fetchTransactions = useCallback(async () => {
    setError("");
    try {
      const [transactionsRes, remindersRes] = await Promise.all([
        fetch("/api/transactions"),
        fetch("/api/reminders"),
      ]);

      if (!transactionsRes.ok || !remindersRes.ok) {
        const status = !transactionsRes.ok ? transactionsRes.status : remindersRes.status;
        if (status === 401) {
          router.push("/login");
          return;
        }
        throw new Error("Failed to fetch transactions");
      }

      const data = await transactionsRes.json();
      const remindersData = await remindersRes.json();
      setTransactions(data);
      setReminders(remindersData || []);
    } catch (error) {
      console.error("Error fetching transactions:", error);
      setError("Could not load your entries. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    fetchTransactions();
  }, [fetchTransactions]);

  useEffect(() => {
    setSelectedIds([]);
    setSelectionMode(false);
    setExpandedTransactionIds([]);
  }, [selectedDate, entriesView, historyMonth]);

  useEffect(() => {
    setVisibleHistoryDays(7);
  }, [historyMonth]);

  const selectedDateValue = selectedDate;
  const todayDate = getTodayBeirut();
  const summaryMonth = entriesView === "history" && historyMonth ? historyMonth : selectedDate.slice(0, 7);
  const monthlySummary = useMemo(() => transactions.reduce((summary, transaction) => {
    if (transaction.date <= todayDate && transaction.date.slice(0, 7) === summaryMonth &&
        (transaction.type === "income" || transaction.type === "expense")) {
      summary[transaction.type] += Number(transaction.amount) || 0;
    }
    return summary;
  }, { income: 0, expense: 0 }), [summaryMonth, todayDate, transactions]);

  const dailyTransactions = useMemo(
    () =>
      transactions
        .filter((transaction) => transaction.date === selectedDateValue)
        .sort(compareTransactions),
    [selectedDateValue, transactions]
  );

  const historyGroups = useMemo(() => {
    const days = new Map();
    for (const transaction of transactions) {
      if (!isValidDateOnly(transaction.date) || transaction.date > todayDate) continue;
      if (!days.has(transaction.date)) days.set(transaction.date, []);
      days.get(transaction.date).push(transaction);
    }
    return [...days.entries()]
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([date, entries]) => ({ date, entries: entries.sort(compareTransactions), summary: summarizeTransactions(entries) }));
  }, [transactions, todayDate]);

  const historyMonths = [...new Set(historyGroups.map((group) => group.date.slice(0, 7)))];
  const filteredHistory = historyGroups.filter((group) => !historyMonth || group.date.startsWith(historyMonth));
  const visibleGroups = entriesView === "history"
    ? filteredHistory.slice(0, visibleHistoryDays)
    : [{ date: selectedDate, entries: dailyTransactions, summary: summarizeTransactions(dailyTransactions) }];
  const hasVisibleEntries = visibleGroups.some((group) => group.entries.length > 0);

  const changeSelectedDate = (value) => {
    if (isValidDateOnly(value) && value <= getTodayBeirut()) {
      setSelectedDate(value);
      setEntriesView("day");
    }
  };

  const moveDay = (offset) => {
    const date = new Date(`${selectedDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    changeSelectedDate(date.toISOString().slice(0, 10));
  };

  const dueReminders = useMemo(
    () =>
      reminders.filter(
        (reminder) => reminder.is_active && new Date(reminder.next_due_at).getTime() <= Date.now()
      ),
    [reminders]
  );

  const toggleSelected = (id) => {
    setSelectedIds((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]
    );
  };

  const toggleExpandedTransaction = (id) => {
    setExpandedTransactionIds((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]
    );
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (manualSavingRef.current || manualSaveUncertain) return;
    let payload;
    try {
      payload = buildTransactionPayload({ amount, description, type, scope, expense_group: expenseGroup, date: selectedDateValue }, { requireDescription: false });
    } catch (failure) {
      setError(failure.message);
      return;
    }

    manualSavingRef.current = true;
    setIsSubmitting(true);
    setError("");
    setNotice("");
    const controller = new AbortController();
    manualRequestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 30_000);

    try {
      const response = await fetch("/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const failure = new Error(result?.error || "Could not save this entry. Your values are still here.");
        failure.uncertain = Boolean(result?.uncertain) || response.status >= 500 || response.status === 408;
        throw failure;
      }
      if (result?.success !== true || !Number.isFinite(result.id) || result.id <= 0) throw new Error("Unconfirmed save");

      setAmount("");
      setDescription("");
      setType("expense");
      setScope("personal");
      setExpenseGroup("usual");
      await fetchTransactions();
      setNotice("Entry added.");
    } catch (failure) {
      if (failure.uncertain !== false) {
        setManualSaveUncertain(true);
        await fetchTransactions();
      } else {
        setError(failure.message);
      }
    } finally {
      clearTimeout(timeout);
      manualRequestRef.current = null;
      manualSavingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;

    setIsBulkDeleting(true);

    try {
      const response = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulkDelete",
          ids: selectedIds,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to delete selected transactions");
      }

      setSelectedIds([]);
      setSelectionMode(false);
      await fetchTransactions();
    } catch (error) {
      console.error("Error deleting selected transactions:", error);
      setError("Could not delete the selected entries. Please try again.");
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handleReminderAction = async (id, action) => {
    try {
      const response = await fetch("/api/reminders", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      });

      if (!response.ok) {
        throw new Error("Failed to update reminder");
      }

      await fetchTransactions();
    } catch (error) {
      console.error("Reminder action error:", error);
      setError("Could not update the reminder. Please try again.");
    }
  };

  if (loading) return <div className={styles.loading} role="status">Loading entries…</div>;

  return (
    <main className={styles.container}>
      <AppHeader title="Entries" />
      {error && <div className={styles.error} role="alert">{error}<button type="button" onClick={fetchTransactions}>Retry</button></div>}
      <div className={styles.summaryStrip} role="group" aria-label="Monthly totals">
        <span className={styles.summaryMonth}>{formatMonth(summaryMonth)}</span>
        <div><span className={styles.summaryLabel}>Expenses</span><strong className={styles.summaryValue}>${formatMoney(monthlySummary.expense)}</strong></div>
        <div><span className={styles.summaryLabel}>Income</span><strong className={styles.summaryValue}>${formatMoney(monthlySummary.income)}</strong></div>
      </div>
      <div className={styles.dateNavigation} role="group" aria-label="Selected day">
        <button type="button" className={styles.dateArrow} aria-label="Previous day" disabled={isSubmitting} onClick={() => moveDay(-1)}><AppIcon name="chevron" size={18} style={{ transform: "rotate(180deg)" }} /></button>
        <label className={styles.browseDate}>
          <span>{formatDisplayDate(selectedDate, true)}</span>
          <input aria-label="Selected date" type="date" form="manual-entry-form" className={styles.dateInput} value={selectedDate}
            max={todayDate} required disabled={isSubmitting} onChange={(event) => changeSelectedDate(event.target.value)} />
        </label>
        <button type="button" className={styles.dateArrow} aria-label="Next day" disabled={selectedDate >= todayDate || isSubmitting} onClick={() => moveDay(1)}><AppIcon name="chevron" size={18} /></button>
        <button type="button" className={styles.todayButton} disabled={(selectedDate === todayDate && entriesView === "day") || isSubmitting} onClick={() => changeSelectedDate(todayDate)}>Today</button>
      </div>
      <div className={styles.entryCard}>
        <form id="manual-entry-form" className={styles.entryFields} onSubmit={handleSubmit}>
          <div className={styles.entryChoices}>
            <div className={styles.segmented} role="group" aria-label="Entry type">
              {["expense", "income"].map((value) => (
                <button key={value} type="button" aria-pressed={type === value} disabled={isSubmitting}
                  className={`${styles.segment} ${type === value ? styles.segmentActive : ""}`}
                  onClick={() => setType(value)}>{value === "expense" ? "Expense" : "Income"}</button>
              ))}
            </div>
            <div className={styles.segmented} role="group" aria-label="Entry scope">
              {["personal", "business"].map((value) => (
                <button key={value} type="button" aria-pressed={scope === value} disabled={isSubmitting}
                  className={`${styles.segment} ${scope === value ? styles.segmentActive : ""}`}
                  onClick={() => setScope(value)}>{value === "personal" ? "Personal" : "Business"}</button>
              ))}
            </div>
          </div>
          <label className={styles.amountInputWrap}>
            <span className={styles.currency}>$</span>
            <input aria-label="Amount in US dollars" type="number" inputMode="decimal" step="0.01" min="0.01" required disabled={isSubmitting}
              className={styles.amountInput} placeholder="0.00" value={amount}
              onChange={(event) => setAmount(event.target.value)} onFocus={(event) => event.target.select()} />
          </label>
          <input aria-label="Description" type="text" className={styles.textInput} disabled={isSubmitting}
            placeholder={type === "income" ? "Who paid you?" : "What was it for?"}
            value={description} autoCapitalize="sentences" maxLength={MAX_DESCRIPTION_LENGTH} onChange={(event) => setDescription(capitalizeDescription(event.target.value))} />
          {type === "expense" && scope === "personal" && <div className={styles.expenseGroup} role="group" aria-label="Expense group">
            <div className={styles.segmented}>
              {Object.entries(expenseGroupLabels).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={expenseGroup === value} disabled={isSubmitting}
                  className={`${styles.segment} ${expenseGroup === value ? styles.segmentActive : ""}`}
                  onClick={() => setExpenseGroup(value)}>{label}</button>
              ))}
            </div>
          </div>}
        </form>
        <div className={styles.entryActions}>
          <button type="submit" form="manual-entry-form" className={styles.saveButton} disabled={isSubmitting || manualSaveUncertain || !amount || Number(amount) <= 0}>
            {isSubmitting ? "Adding…" : "Add entry"}
          </button>
          <VoiceEntry selectedDate={selectedDateValue} scope={scope} expenseGroup={expenseGroup} disabled={isSubmitting || manualSaveUncertain}
            onSaved={() => { fetchTransactions(); setNotice("Entry added."); }} onCheckEntries={fetchTransactions} />
        </div>
        {manualSaveUncertain && <div className={styles.error} role="alert">
          <span>The save could not be confirmed. Check your entries below before adding it again.</span>
          <button type="button" onClick={() => setManualSaveUncertain(false)}>I checked my entries</button>
        </div>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
      </div>
      {dueReminders.length > 0 && (
        <details className={styles.reminderPanel}>
          <summary>{dueReminders.length} {dueReminders.length === 1 ? "reminder due" : "reminders due"}</summary>
          <Link className={styles.secondaryButton} href="/settings#notifications">Notification settings</Link>
          {dueReminders.map((reminder) => (
            <div key={reminder.id} className={styles.reminderItem}>
              <span>{reminder.title}</span><div className={styles.reminderActions}>
                <button type="button" className={styles.secondaryButton} onClick={() => handleReminderAction(reminder.id, "done")}>Done</button>
                <button type="button" className={styles.secondaryButton} onClick={() => handleReminderAction(reminder.id, "pause")}>Pause</button>
              </div>
            </div>
          ))}
        </details>
      )}
      <section className={styles.daySection} aria-label={entriesView === "history" ? "Entry history" : "Entries for selected date"}>
        <div className={styles.historyHeader}>
          <div className={styles.viewSwitch} aria-label="Entry view">
            <button type="button" aria-pressed={entriesView === "day"} onClick={() => setEntriesView("day")}>Day</button>
            <button type="button" aria-pressed={entriesView === "history"} onClick={() => setEntriesView("history")}>History</button>
          </div>
          {hasVisibleEntries && <button type="button" className={styles.selectionToggle} onClick={() => { setSelectionMode((previous) => !previous); setSelectedIds([]); }}>
            {selectionMode ? "Cancel" : "Select"}
          </button>}
        </div>
        {entriesView === "history" && (
          <label className={styles.historyFilter}>
            <span>Browse entries</span>
            <select aria-label="History month" value={historyMonth} onChange={(event) => setHistoryMonth(event.target.value)}>
              <option value="">All months</option>
              {historyMonths.map((month) => <option key={month} value={month}>{formatMonth(month)}</option>)}
            </select>
          </label>
        )}
        {selectionMode && selectedIds.length > 0 && <div className={styles.bulkBar}>
          <span>{selectedIds.length} selected</span><button type="button" className={styles.bulkDeleteButton} onClick={handleBulkDelete} disabled={isBulkDeleting}>
            {isBulkDeleting ? "Deleting…" : "Delete selected"}
          </button>
        </div>}
        {visibleGroups.map((group) => (
          <section key={group.date} className={styles.dayGroup} aria-label={`Entries for ${group.date}`}>
            <div className={styles.dayHeader}>
              <h2>{formatDisplayDate(group.date, true)}</h2>
              {(group.summary.expense > 0 || group.summary.income > 0) && (
                <div className={styles.dayTotals} aria-label="Daily totals">
                  {group.summary.income > 0 && <span className={styles.amountIncome}>Received ${formatMoney(group.summary.income, 2)}</span>}
                  {group.summary.expense > 0 && <span>Paid ${formatMoney(group.summary.expense, 2)}</span>}
                </div>
              )}
            </div>
            <div className={styles.transactionList}>
          {group.entries.length === 0 ? <p className={styles.emptyState}>No entries for this day.</p> : group.entries.map((transaction) => (
            <article key={transaction.id} className={`${styles.transactionCard} ${selectionMode ? styles.selecting : ""}`}>
              {selectionMode && <button type="button" className={styles.selectCircle} aria-label={`Select ${transaction.notes || transaction.category}`}
                aria-pressed={selectedIds.includes(transaction.id)} onClick={() => toggleSelected(transaction.id)}>{selectedIds.includes(transaction.id) ? "✓" : ""}</button>}
              <button type="button" className={styles.transactionToggle} aria-expanded={expandedTransactionIds.includes(transaction.id)}
                onClick={() => toggleExpandedTransaction(transaction.id)} disabled={selectionMode}>
                <span className={styles.transactionTitle}>{transaction.notes || transaction.category}</span>
                {transaction.scope === "business" && <span className={styles.transactionMeta}>Business</span>}
              </button>
              <strong className={`${styles.transactionAmount} ${transaction.type === "income" ? styles.amountIncome : ""}`}>
                {transaction.type === "income" ? "+" : "−"}${amountsHidden ? HIDDEN_AMOUNT : Number(transaction.amount).toFixed(2)}
              </strong>
              {expandedTransactionIds.includes(transaction.id) && <div className={styles.transactionDetail}>
                {transaction.type === "expense" && transaction.scope !== "business" && <>{expenseGroupLabels[transaction.expense_group || "usual"]} · </>}
                {transaction.category} · {formatDisplayDate(transaction.date)}
              </div>}
            </article>
          ))}
            </div>
          </section>
        ))}
        {visibleGroups.length === 0 && <p className={styles.emptyState}>No entries yet.</p>}
        {entriesView === "history" && filteredHistory.length > visibleHistoryDays && (
          <button type="button" className={styles.loadEarlier} onClick={() => setVisibleHistoryDays((count) => count + 7)}>Show earlier entries</button>
        )}
      </section>
      <BottomNav active="dashboard" />
    </main>
  );
}
