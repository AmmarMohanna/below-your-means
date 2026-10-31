"use client";

import { createContext, useContext, useEffect, useState } from "react";

export const HIDDEN_AMOUNT = "••••";
const STORAGE_KEY = "bym-hide-amounts";
const MoneyVisibilityContext = createContext(null);

export function MoneyVisibilityProvider({ children }) {
  // Start hidden so a saved preference cannot expose amounts during hydration.
  const [amountsHidden, setAmountsHidden] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      setAmountsHidden(localStorage.getItem(STORAGE_KEY) === "true");
    } catch {
      // Keep amounts hidden when browser storage is unavailable.
    }
    setReady(true);

    const syncPreference = (event) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        setAmountsHidden(event.newValue === "true");
      }
    };
    window.addEventListener("storage", syncPreference);
    return () => window.removeEventListener("storage", syncPreference);
  }, []);

  function toggleAmounts() {
    const next = !amountsHidden;
    setAmountsHidden(next);
    try {
      localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // The toggle still works for this session without browser storage.
    }
  }

  return <MoneyVisibilityContext.Provider value={{ amountsHidden, ready, toggleAmounts }}>
    {children}
  </MoneyVisibilityContext.Provider>;
}

export function useMoneyVisibility() {
  const context = useContext(MoneyVisibilityContext);
  if (!context) throw new Error("Money visibility requires MoneyVisibilityProvider.");
  return context;
}

export function MoneyInput(props) {
  const { amountsHidden } = useMoneyVisibility();
  if (!amountsHidden) return <input {...props} />;

  // Do not leave the real amount in an input's accessible value or DOM attributes.
  return <input {...props} type="text" value={HIDDEN_AMOUNT} placeholder={HIDDEN_AMOUNT}
    min={undefined} max={undefined} step={undefined} disabled readOnly
    title="Show amounts to edit" />;
}
