"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AppHeader from "@/components/AppHeader";
import { HIDDEN_AMOUNT, useMoneyVisibility } from "@/components/MoneyVisibility";
import BottomNav from "@/components/BottomNav";
import MonthlyExpenseChart from "@/components/MonthlyExpenseChart";
import AppIcon from "@/components/AppIcon";
import { getTodayBeirut } from "@/lib/date";
import { EXPENSE_GROUP_LABELS, getExpenseGroup } from "@/lib/transaction-entry";
import styles from "./analytics.module.css";

const displayMoney = (value) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
const dateLabel = (value, options) => new Date(`${value}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const monthLabel = (value) => dateLabel(`${value}-01`, { month: "short", year: "numeric" });

function elapsedLabel(end, year) {
  const day = Number(end.slice(8));
  const options = { month: "short" };
  if (!end.startsWith(String(year))) options.year = "numeric";
  return `${day === 1 ? "1" : `1–${day}`} ${dateLabel(end, options)}`;
}

function comparisonLabel(data) {
  const comparison = data.comparison;
  const period = data.period.isPartial
    ? elapsedLabel(comparison.end, data.year)
    : monthLabel(comparison.month);
  if (comparison.percent === null) return `No expenses in ${period}.`;
  if (comparison.difference === 0) return `Unchanged from ${period}.`;
  return `${displayMoney(Math.abs(comparison.difference))} ${comparison.difference > 0 ? "more" : "less"} than ${period}`;
}

export default function Analytics() {
  const { amountsHidden } = useMoneyVisibility();
  const money = (value) => amountsHidden ? HIDDEN_AMOUNT : displayMoney(value);
  const router = useRouter();
  const [month, setMonth] = useState("");
  const [scope, setScope] = useState("all");
  const [expenseGroup, setExpenseGroup] = useState("all");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  // A dashboard left open overnight should follow the Beirut calendar.
  useEffect(() => {
    let day = getTodayBeirut();
    const refresh = () => {
      const today = getTodayBeirut();
      if (today === day || document.hidden) return;
      day = today;
      setRetry((value) => value + 1);
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const query = new URLSearchParams({ scope });
        if (expenseGroup !== "all") query.set("expense_group", expenseGroup);
        if (month) query.set("month", month);
        const response = await fetch(`/api/analytics?${query}`, { signal: controller.signal, cache: "no-store" });
        if (response.status === 401 || response.redirected) {
          router.push("/login");
          return;
        }
        if (!response.ok) throw new Error("Unable to load the dashboard. Please try again.");
        const result = await response.json();
        if (!controller.signal.aborted) setData(result);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message || "Unable to load the dashboard.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [month, scope, expenseGroup, retry, router]);

  const selectedType = EXPENSE_GROUP_LABELS[data?.expenseGroup];
  const listedExpenses = selectedType ? data.expenses : data?.largest;
  const currentMonth = data?.asOf.slice(0, 7);
  const currentYear = currentMonth?.slice(0, 4);
  const selectedMonth = month || currentMonth;
  const year = selectedMonth?.slice(0, 4);
  const months = data?.availableMonths || [];
  const years = new Set(months.map((value) => value.slice(0, 4)));
  // Keep the previous year accessible even before the first full year of use.
  if (currentYear) years.add(String(Number(currentYear) - 1));
  const yearTotal = data ? data.monthly.reduce((sum, item) => sum + Math.round(item.total * 100), 0) / 100 : 0;
  const selectMonth = (value) => setMonth(value === currentMonth ? "" : value);

  return (
    <main className={styles.container}>
      <AppHeader title="Dashboard" />
      <div className={styles.controls}>
        {data && (
          <div className={styles.period} role="group" aria-label="Dashboard period">
            <select aria-label="Year" value={year} onChange={(event) => {
              // The API lists the latest available month of each year first.
              const target = event.target.value;
              selectMonth(months.find((value) => value.startsWith(target)) || `${target}-12`);
            }}>
              {[...years].sort().reverse().map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <select aria-label="Month" value={selectedMonth} onChange={(event) => selectMonth(event.target.value)}>
              {months.filter((value) => value.startsWith(year)).map((value) => (
                <option key={value} value={value}>{dateLabel(`${value}-01`, { month: "long" })}</option>
              ))}
            </select>
          </div>
        )}
        <div className={styles.filters} role="group" aria-label="Expense scope">
          {[['all', 'All'], ['personal', 'Personal'], ['business', 'Business']].map(([value, label]) => (
            <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); setExpenseGroup("all"); }}>{label}</button>
          ))}
        </div>
      </div>

      {error ? (
        <div className={styles.message} role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>Try again</button>
        </div>
      ) : loading ? <p className={styles.message} role="status">Loading dashboard…</p> : data && (
        <>
          <section className={styles.outflow} aria-labelledby="outflow-label">
            <h2 id="outflow-label" className={styles.label}>Recorded outflow{selectedType ? ` · ${selectedType}` : ""}{data.period.isPartial ? ` · ${elapsedLabel(data.period.end, data.year)}` : ""}</h2>
            <p className={styles.total}>{money(data.total)}</p>
            <p className={`${styles.supporting} ${styles.comparison}`} data-direction={amountsHidden || !data.comparison || data.comparison.percent === null || data.comparison.difference === 0 ? "flat" : data.comparison.difference > 0 ? "up" : "down"}>
              {!amountsHidden && data.comparison?.percent !== null && data.comparison?.difference !== 0 && <AppIcon name={data.comparison.difference > 0 ? "outgoing" : "incoming"} size={14} strokeWidth={2.4} />}
              <span>{amountsHidden ? HIDDEN_AMOUNT : comparisonLabel(data)}</span>
            </p>
          </section>

          {scope === "personal" && <section className={`${styles.panel} ${styles.expenseTypes}`} aria-labelledby="expense-types-title">
            <div className={styles.panelHeader}>
              <div><h2 id="expense-types-title">Expenses by type</h2><p className={styles.supporting}>Personal · {monthLabel(data.month)}</p></div>
              <button className={styles.allTypes} type="button" aria-pressed={!selectedType} onClick={() => setExpenseGroup("all")}>All types</button>
            </div>
            <div className={styles.typeCards} role="group" aria-label="Review expenses by type">
              {(data.expenseGroups || []).map((item) => <button key={item.group} type="button" aria-pressed={data.expenseGroup === item.group}
                onClick={() => { setScope("personal"); setExpenseGroup(item.group); }}>
                <span>{EXPENSE_GROUP_LABELS[item.group]}</span>
                <strong>{money(item.total)}</strong>
                <span className={styles.typeCount}>{item.count} {item.count === 1 ? "expense" : "expenses"}</span>
              </button>)}
            </div>
          </section>}

          <section className={styles.panel} aria-labelledby="monthly-title">
            <div className={styles.panelHeader}>
              <div><h2 id="monthly-title">Month by month</h2><p className={styles.supporting}>{selectedType ? `${selectedType} expenses` : "Expenses"} · USD</p></div>
              <div className={styles.year}>
                <span>{data.year} {data.year === Number(currentYear) ? "to date" : "total"}</span>
                <strong>{money(yearTotal)}</strong>
              </div>
            </div>
            <MonthlyExpenseChart monthly={data.monthly} month={data.month} asOf={data.asOf} onMonthSelect={selectMonth} />
          </section>

          <section className={`${styles.panel} ${styles.largest}`} aria-labelledby="largest-title">
            <h2 id="largest-title">{selectedType ? `${selectedType} expenses` : "Expenses of $200 or more"}</h2>
            {listedExpenses.length ? <ul className={styles.list}>
              {listedExpenses.map((item) => <li key={item.id} className={styles.listRow}>
                <div className={styles.rowDescription}><p>{item.label}</p><span>{dateLabel(item.date, { day: "numeric", month: "short" })} · {item.scope === "business" ? "Business" : EXPENSE_GROUP_LABELS[getExpenseGroup({ ...item, type: "expense" })]}</span></div>
                <strong>{money(item.amount)}</strong>
              </li>)}
            </ul> : <p className={styles.empty}>{selectedType ? `No ${selectedType.toLowerCase()} expenses this month.` : "No expenses of $200 or more this month."}</p>}
          </section>
        </>
      )}
      <BottomNav active="analytics" />
    </main>
  );
}
