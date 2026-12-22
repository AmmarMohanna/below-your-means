"use client";

import Link from "next/link";

import AppIcon from "./AppIcon";

import styles from "./bottom-nav.module.css";

const navItems = [
  { key: "dashboard", label: "Entries", icon: "entries", href: "/dashboard" },
  { key: "accounts", label: "Money", icon: "money", href: "/accounts" },
  { key: "lifestyle", label: "Life", icon: "life", href: "/lifestyle" },
  { key: "analytics", label: "Dashboard", icon: "analytics", href: "/analytics" },
];

export default function BottomNav({ active, onActiveNavigate }) {
  return (
    <nav className={styles.bottomNav} aria-label="Main navigation">
      <span className={styles.brand}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.brandMark} src="/icons/icon-192x192.png" alt="" width={28} height={28} />
        BelowYourMeans
      </span>
      {navItems.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          onNavigate={active === item.key && onActiveNavigate ? (event) => {
            event.preventDefault();
            onActiveNavigate();
          } : undefined}
          aria-current={active === item.key ? "page" : undefined}
          className={`${styles.navItem} ${active === item.key ? styles.active : ""}`}
        >
          <span className={styles.iconWrap}><AppIcon name={item.icon} size={24} strokeWidth={active === item.key ? 2.1 : 1.7} /></span>
          <span className={styles.label}>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}
