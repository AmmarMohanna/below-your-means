"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import AppIcon from "./AppIcon";
import { useMoneyVisibility } from "./MoneyVisibility";
import styles from "./app-header.module.css";

export default function AppHeader({ title, children }) {
  const pathname = usePathname();
  const { amountsHidden, ready, toggleAmounts } = useMoneyVisibility();
  const visibilityLabel = amountsHidden ? "Show amounts" : "Hide amounts";

  return (
    <header className={styles.header}>
      <div className={styles.row}>
        <h1 className={styles.title}>{title}</h1>
        <div className={styles.actions}>
          <button type="button" className={styles.settings} onClick={toggleAmounts} disabled={!ready}
            aria-label={visibilityLabel} title={visibilityLabel} aria-pressed={amountsHidden}>
            <AppIcon name={amountsHidden ? "eyeOff" : "eye"} />
          </button>
          <Link href="/settings" className={styles.settings} aria-label="Settings" title="Settings" aria-current={pathname === "/settings" ? "page" : undefined}>
            <AppIcon name="settings" />
          </Link>
        </div>
      </div>
      {children ? <div className={styles.content}>{children}</div> : null}
    </header>
  );
}
