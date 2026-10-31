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
      <span className={styles.brand}>BelowYourMeans</span>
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
          <AppIcon name={item.icon} />
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}
