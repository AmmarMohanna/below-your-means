"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PaymentAccount from "@/components/PaymentAccount";
import PurchaseSuggestions from "./PurchaseSuggestions";
import DueReminders from "./DueReminders";

import BottomNav from "@/components/BottomNav";
import AppHeader from "@/components/AppHeader";
import AppIcon from "@/components/AppIcon";
import { HIDDEN_AMOUNT, useMoneyVisibility } from "@/components/MoneyVisibility";
import { getTodayBeirut, isValidDateOnly } from "@/lib/date";
import { buildTransactionPayload, capitalizeDescription, MAX_DESCRIPTION_LENGTH, EXPENSE_GROUP_LABELS as expenseGroupLabels, getExpenseGroup } from "@/lib/transaction-entry";

import styles from "./dashboard.module.css";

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

function displayMoney(value, fractionDigits = Number.isInteger(value) ? 0 : 2) {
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
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState("");
  const [suggest, setSuggest] = useState(false);
  const [monthlySummary, setMonthlySummary] = useState(null);
  const [historyMonths, setHistoryMonths] = useState([]);
  const [nextPage, setNextPage] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now);
  const feedRequest = useRef(null);
  const [selectedDate, setSelectedDate] = useState(() => getTodayBeirut());
  const [entriesView, setEntriesView] = useState("day");
  const [historyMonth, setHistoryMonth] = useState("");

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

  const selectedDateValue = selectedDate;
  const todayDate = getTodayBeirut();
  const summaryMonth = entriesView === "history" && historyMonth ? historyMonth : selectedDate.slice(0, 7);

  useEffect(() => {
    let previousDay = getTodayBeirut();
    function tick() {
      const currentDay = getTodayBeirut();
      if (currentDay !== previousDay) {
        const old = previousDay;
        setSelectedDate(value => value === old ? currentDay : value);
        previousDay = currentDay;
      }
      setNow(Date.now());
    }
    const timer = setInterval(tick, 15000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);

  const fetchTransactions = useCallback(async (before = null) => {
    feedRequest.current?.abort();
    const controller = new AbortController();
    feedRequest.current = controller;
    setError("");
    setRefreshing(true);
    try {
      const query = new URLSearchParams({ view: entriesView, date: selectedDate });
      if (entriesView === "history" && historyMonth) query.set("month", historyMonth);
      if (before) query.set("before", before);
      const response = await fetch(`/api/transactions?${query}`, { signal: controller.signal, cache: "no-store" });
      if (response.status === 401) return router.push("/login");
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (controller.signal.aborted) return;
      if (!Array.isArray(page.entries) || (!before && (!page.totals || !Array.isArray(page.accounts)))) throw new Error();
      if (!before) {
        setAccounts(page.accounts);
        setAccountId(current => page.accounts.some(item => String(item.id) === current) ? current : "");
        setMonthlySummary(page.totals);
        setHistoryMonths(page.months);
      }
      setTransactions(rows => before ? [...rows, ...page.entries] : page.entries);
      setNextPage(page.next);
    } catch {
      if (!controller.signal.aborted) setError("Could not load your entries. Please try again.");
    } finally {
      if (!controller.signal.aborted) { setLoading(false); setRefreshing(false); }
    }
  }, [router, entriesView, selectedDate, historyMonth]);

  useEffect(() => {
    setTransactions([]);
    setNextPage(null);
    setMonthlySummary(null);
    setSelectedIds([]);
    setSelectionMode(false);
    setExpandedTransactionIds([]);
    fetchTransactions();
    return () => feedRequest.current?.abort();
  }, [fetchTransactions]);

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

  const visibleGroups = entriesView === "history"
    ? historyGroups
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
    if (manualSavingRef.current || manualSaveUncertain || !monthlySummary) return;
    let payload;
    try {
      payload = buildTransactionPayload({ account_id: accountId ? Number(accountId) : null, amount, description, type, scope, expense_group: expenseGroup, date: selectedDateValue }, { requireDescription: false });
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
      setSuggest(false);
      setAccountId("");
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

  if (loading) return <div className={styles.loading} role="status">Loading entries…</div>;

  const isToday = selectedDate === todayDate;

  return (
    <main className={styles.container}>
      <AppHeader title="Entries" />
      {error && <div className={styles.error} role="alert">{error}<button type="button" onClick={() => fetchTransactions()}>Retry</button></div>}
      <div className={styles.composeColumn}>
      {monthlySummary && <div className={styles.summaryStrip} role="group" aria-label="Monthly totals">
        <div className={styles.meansTop}>
          <span className={styles.summaryMonth}>{formatMonth(summaryMonth)}</span>
        </div>
        <div className={styles.meansFigures}>
          <div className={styles.meansFigure}><span className={styles.summaryLabel}>Expenses</span><strong className={styles.summaryValue}>${formatMoney(monthlySummary.expense)}</strong></div>
          <div className={`${styles.meansFigure} ${styles.meansIncome}`}><span className={styles.summaryLabel}>Income</span><strong className={styles.summaryValue}>${formatMoney(monthlySummary.income)}</strong></div>
        </div>
      </div>}
      <div className={styles.dateNavigation} role="group" aria-label="Selected day">
        <div className={styles.dateCapsule}>
          <button type="button" className={styles.dateArrow} aria-label="Previous day" disabled={isSubmitting} onClick={() => moveDay(-1)}><AppIcon name="chevron" size={18} style={{ transform: "rotate(180deg)" }} /></button>
          <label className={styles.browseDate}>
            <span>{formatDisplayDate(selectedDate, true)}</span>
            <input aria-label="Selected date" type="date" form="manual-entry-form" className={styles.dateInput} value={selectedDate}
              max={todayDate} required disabled={isSubmitting} onChange={(event) => changeSelectedDate(event.target.value)} />
          </label>
          <button type="button" className={styles.dateArrow} aria-label="Next day" disabled={selectedDate >= todayDate || isSubmitting} onClick={() => moveDay(1)}><AppIcon name="chevron" size={18} /></button>
        </div>
        <button type="button" className={`${styles.todayButton} ${isToday ? styles.todayButtonCurrent : ""}`} disabled={(selectedDate === todayDate && entriesView === "day") || isSubmitting} onClick={() => changeSelectedDate(todayDate)}>Today</button>
      </div>
      {entriesView === "day" && <div className={styles.entryCard} data-type={type}>
        <form id="manual-entry-form" className={styles.entryFields} onSubmit={handleSubmit}>
          <div className={styles.entryChoices}>
            <div className={styles.segmented} role="group" aria-label="Entry type">
              {["expense", "income"].map((value) => (
                <button key={value} type="button" aria-pressed={type === value} disabled={isSubmitting}
                  className={`${styles.segment} ${type === value ? styles.segmentActive : ""}`}
                  onClick={() => { setType(value); setSuggest(false); }}>{value === "expense" ? "Expense" : "Income"}</button>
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
            placeholder="Description"
            value={description} autoCapitalize="sentences" maxLength={MAX_DESCRIPTION_LENGTH} autoComplete="off"
            onKeyDown={(event) => { if (event.key === "Escape") setSuggest(false); }}
            onChange={(event) => { setDescription(capitalizeDescription(event.target.value)); setSuggest(true); }} />
          {suggest && type === "expense" && !isSubmitting && <PurchaseSuggestions description={description} onSelect={(item) => {
            setDescription(item.notes);
            setScope(item.scope);
            setExpenseGroup(item.expense_group || "usual");
            if (!amount && !amountsHidden) setAmount(String(item.amount));
            setSuggest(false);
          }} />}
          {type === "expense" && scope === "personal" && <div className={styles.expenseGroup} role="group" aria-label="Expense group">
            <div className={styles.segmented}>
              {Object.entries(expenseGroupLabels).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={expenseGroup === value} disabled={isSubmitting}
                  className={`${styles.segment} ${expenseGroup === value ? styles.segmentActive : ""}`}
                  onClick={() => setExpenseGroup(value)}>{label}</button>
              ))}
            </div>
          </div>}
          <PaymentAccount accounts={accounts} income={type === "income"} disabled={isSubmitting}
            value={accountId} onChange={event => setAccountId(event.target.value)} />
          <button type="submit" className={styles.saveButton} disabled={isSubmitting || !monthlySummary || manualSaveUncertain || !amount || Number(amount) <= 0}>
            {isSubmitting ? "Adding…" : "Add entry"}
          </button>
        </form>
        {manualSaveUncertain && <div className={styles.error} role="alert">
          <span>The save could not be confirmed. Check your entries below before adding it again.</span>
          <button type="button" onClick={() => setManualSaveUncertain(false)}>I checked my entries</button>
        </div>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
      </div>}
      </div>
      <section className={styles.daySection} aria-label={entriesView === "history" ? "Entry history" : "Entries for selected date"}>
        <div className={styles.historyHeader}>
          <div className={styles.viewSwitch} role="group" aria-label="Entry view">
            <button type="button" disabled={isSubmitting || isBulkDeleting} aria-pressed={entriesView === "day"} onClick={() => setEntriesView("day")}>Day</button>
            <button type="button" disabled={isSubmitting || isBulkDeleting} aria-pressed={entriesView === "history"} onClick={() => { setSuggest(false); setEntriesView("history"); }}>History</button>
          </div>
          {hasVisibleEntries && <button type="button" className={`${styles.selectionToggle} ${selectionMode ? styles.selectionToggleOn : ""}`} onClick={() => { setSelectionMode((previous) => !previous); setSelectedIds([]); }}>
            {selectionMode ? "Cancel" : "Select"}
          </button>}
        </div>
        {entriesView === "history" && (
          <label className={styles.historyFilter}>
            <span>Browse entries</span>
            <select aria-label="History month" disabled={isSubmitting || isBulkDeleting} value={historyMonth} onChange={(event) => setHistoryMonth(event.target.value)}>
              <option value="">All months</option>
              {historyMonths.map((month) => <option key={month} value={month}>{formatMonth(month)}</option>)}
            </select>
          </label>
        )}
        {selectionMode && selectedIds.length > 0 && <div className={styles.bulkBar}>
          <span>{selectedIds.length} selected</span><button type="button" className={styles.bulkDeleteButton} onClick={handleBulkDelete} disabled={isBulkDeleting}>
            {isBulkDeleting ? "Deleting…" : "Delete selected"}
          </button>
          {transactions.some(row => row.account_id && selectedIds.includes(row.id)) &&
            <small role="status">Deleting these entries also reverses their balance changes.</small>}
        </div>}
        {isToday && entriesView === "day" && <DueReminders now={now} />}
        <div className={styles.timeline} aria-busy={refreshing}>
        {!monthlySummary && refreshing && <p className={styles.emptyState} role="status">Loading entries…</p>}
        {monthlySummary && visibleGroups.map((group) => (
          <section key={group.date} className={styles.dayGroup} aria-label={`Entries for ${group.date}`}>
            <div className={styles.dayHeader}>
              <h2>{formatDisplayDate(group.date, true)}</h2>
              {(group.summary.expense > 0 || group.summary.income > 0) && (
                <div className={styles.dayTotals} aria-label="Daily totals">
                  {group.summary.income > 0 && <span className={`${styles.dayTotal} ${styles.amountIncome}`}>Received ${formatMoney(group.summary.income, 2)}</span>}
                  {group.summary.expense > 0 && <span className={styles.dayTotal}>Paid ${formatMoney(group.summary.expense, 2)}</span>}
                </div>
              )}
            </div>
            <div className={styles.transactionList}>
          {group.entries.length === 0 ? <p className={styles.emptyState}>No entries for this day.</p> : group.entries.map((transaction) => (
            <article key={transaction.id} className={`${styles.transactionCard} ${selectionMode ? styles.selecting : ""} ${selectedIds.includes(transaction.id) ? styles.selectedRow : ""}`}>
              {selectionMode && <button type="button" className={styles.selectCircle} aria-label={`Select ${transaction.notes || transaction.category}`}
                aria-pressed={selectedIds.includes(transaction.id)} onClick={() => toggleSelected(transaction.id)}>{selectedIds.includes(transaction.id) ? "✓" : ""}</button>}
              <button type="button" className={styles.transactionToggle} aria-expanded={expandedTransactionIds.includes(transaction.id)}
                onClick={() => toggleExpandedTransaction(transaction.id)} disabled={selectionMode}>
                <span className={styles.transactionTitle}>{transaction.notes || transaction.category}</span>
                {transaction.scope === "business" && <span className={styles.transactionMeta}>Business</span>}
                {getExpenseGroup(transaction) && <span className={styles.transactionMeta}>{expenseGroupLabels[getExpenseGroup(transaction)]}</span>}
              </button>
              <strong className={`${styles.transactionAmount} ${transaction.type === "income" ? styles.amountIncome : ""}`}>
                {transaction.type === "income" ? "+" : "−"}${amountsHidden ? HIDDEN_AMOUNT : displayMoney(transaction.amount, 2)}
              </strong>
              {expandedTransactionIds.includes(transaction.id) && <div className={styles.transactionDetail}>
                {transaction.type === "expense" && transaction.scope !== "business" && <>{expenseGroupLabels[transaction.expense_group || "usual"]} · </>}
                {transaction.category} · {formatDisplayDate(transaction.date)}
                {transaction.account_id && <> · {accounts.find(account => account.id === transaction.account_id)?.location}</>}
              </div>}
            </article>
          ))}
            </div>
          </section>
        ))}
        </div>
        {monthlySummary && visibleGroups.length === 0 && <p className={styles.emptyState}>No entries yet.</p>}
        {entriesView === "history" && nextPage && (
          <button type="button" className={styles.loadEarlier} disabled={refreshing} onClick={() => fetchTransactions(nextPage)}>Show earlier entries</button>
        )}
      </section>
      <BottomNav active="dashboard" />
    </main>
  );
}
