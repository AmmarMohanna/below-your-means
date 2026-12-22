"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import AppIcon from "./AppIcon";
import { useMoneyVisibility } from "./MoneyVisibility";
import styles from "./app-header.module.css";

function todayLabel() {
  return new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Beirut", weekday: "long", day: "numeric", month: "long" });
}

export default function AppHeader({ title, eyebrow, children }) {
  const pathname = usePathname();
  const { amountsHidden, ready, toggleAmounts } = useMoneyVisibility();
  const visibilityLabel = amountsHidden ? "Show amounts" : "Hide amounts";
  // The date is client-only so a prerendered page never shows a stale day.
  const [date, setDate] = useState("");
  useEffect(() => {
    const refresh = () => setDate(todayLabel());
    refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  return (
    <header className={styles.header}>
      <div className={styles.row}>
        <div className={styles.titles}>
          <p className={styles.eyebrow} aria-hidden={!eyebrow && !date}>{eyebrow || date || " "}</p>
          <h1 className={styles.title}>{title}</h1>
        </div>
        <div className={styles.actions}>
          <button type="button" className={`${styles.iconButton} ${amountsHidden ? styles.iconButtonOn : ""}`} onClick={toggleAmounts} disabled={!ready}
            aria-label={visibilityLabel} title={visibilityLabel} aria-pressed={amountsHidden}>
            <AppIcon name={amountsHidden ? "eyeOff" : "eye"} size={20} />
          </button>
          <Link href="/settings" className={styles.iconButton} aria-label="Settings" title="Settings" aria-current={pathname === "/settings" ? "page" : undefined}>
            <AppIcon name="settings" size={20} />
          </Link>
        </div>
      </div>
      {children ? <div className={styles.content}>{children}</div> : null}
    </header>
  );
}
