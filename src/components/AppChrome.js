"use client";

import { usePathname } from "next/navigation";
import PushRegistrationSync from "./PushRegistrationSync";
import { MoneyVisibilityProvider } from "./MoneyVisibility";

export default function AppChrome({ children }) {
  const pathname = usePathname();
  const page = pathname === "/login" ? "login" : pathname?.startsWith("/accounts") ? "money"
    : pathname?.startsWith("/lifestyle") ? "life"
      : pathname?.startsWith("/analytics") ? "analytics"
        : pathname?.startsWith("/settings") ? "settings" : "today";

  return <MoneyVisibilityProvider><div className="appChrome" data-page={page}>
    <PushRegistrationSync active={Boolean(pathname) && page !== "login" && page !== "settings"} />
    {children}
  </div></MoneyVisibilityProvider>;
}
