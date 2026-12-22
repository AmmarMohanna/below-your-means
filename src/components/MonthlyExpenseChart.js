"use client";

import { useLayoutEffect, useRef } from "react";
import { HIDDEN_AMOUNT, useMoneyVisibility } from "./MoneyVisibility";
import styles from "./monthly-expense-chart.module.css";

const formatMoney = (value) => new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2,
}).format(value);
const fullMoney = (value) => new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 2,
}).format(value);
const dateLabel = (value, options) => new Date(`${value}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });

export default function MonthlyExpenseChart({ monthly, month, asOf, onMonthSelect }) {
  const { amountsHidden } = useMoneyVisibility();
  const scrollRef = useRef(null);
  const money = (value) => amountsHidden ? HIDDEN_AMOUNT : formatMoney(value);
  const accessibleMoney = (value) => amountsHidden ? HIDDEN_AMOUNT : fullMoney(value);
  const maximum = Math.max(0, ...monthly.map((item) => item.total));
  const columnWidth = Math.max(60, ...monthly.map((item) => money(item.total).length * 8 + 10));

  useLayoutEffect(() => {
    const container = scrollRef.current;
    const alignMonth = () => {
      const chart = container.firstElementChild;
      const padding = getComputedStyle(container);
      const available = container.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      const gap = parseFloat(getComputedStyle(chart).columnGap);
      const visibleCount = Math.max(1, Math.min(monthly.length, Math.floor((available + gap) / (columnWidth + gap))));
      const width = (available - gap * (visibleCount - 1)) / visibleCount;
      container.style.setProperty("--column-width", `${width}px`);
      const selected = container?.querySelector('[aria-pressed="true"]');
      if (!selected || container.scrollWidth <= container.clientWidth) return;
      const index = [...chart.children].indexOf(selected);
      container.scrollLeft = Math.max(0, index - visibleCount + 1) * (width + gap);
    };
    alignMonth();
    const observer = new ResizeObserver(alignMonth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [month, monthly, columnWidth]);

  return <>
    <div ref={scrollRef} className={styles.scroll} role="region" aria-label="Monthly expenses">
      <div className={styles.chart} style={{ "--month-count": monthly.length, "--month-width": `${columnWidth}px` }}
        role="group" aria-label="Monthly outflow; bars start at zero. Select a month to see its expenses.">
        {monthly.map((item) => <button key={item.month} type="button" data-month={item.month}
          className={styles.month} aria-pressed={item.month === month}
          aria-current={item.month === asOf.slice(0, 7) ? "date" : undefined}
          aria-label={`${dateLabel(`${item.month}-01`, { month: "short", year: "numeric" })}${item.isPartial ? " so far" : ""}: ${accessibleMoney(item.total)} recorded outflow. Select month.`}
          title={`${dateLabel(`${item.month}-01`, { month: "short", year: "numeric" })}: ${accessibleMoney(item.total)}`}
          onClick={() => onMonthSelect(item.month)}>
          <span className={styles.value} aria-hidden="true">{money(item.total)}</span>
          <span className={styles.barArea} aria-hidden="true">
            <span className={styles.bar} style={{ height: `${!amountsHidden && maximum > 0 ? item.total / maximum * 100 : 0}%` }} />
          </span>
          <span className={styles.label} aria-hidden="true">{dateLabel(`${item.month}-01`, { month: "short" })}</span>
        </button>)}
      </div>
    </div>
    {monthly.some((item) => item.isPartial) && <p className={styles.note}>Through {dateLabel(asOf, { day: "numeric", month: "short", year: "numeric" })}</p>}
  </>;
}
