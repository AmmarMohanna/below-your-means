import { useEffect, useState } from "react";
import { EXPENSE_GROUP_LABELS } from "@/lib/transaction-entry";
import { useMoneyVisibility } from "@/components/MoneyVisibility";
import AppIcon from "@/components/AppIcon";
import styles from "./dashboard.module.css";

export default function PurchaseSuggestions({ description, onSelect }) {
  const [results, setResults] = useState([]);
  const { amountsHidden } = useMoneyVisibility();
  const prefix = description.trim();
  useEffect(() => {
    setResults([]);
    if (!prefix) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/transactions/suggestions", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefix }), signal: controller.signal,
        });
        if (!response.ok) return;
        const data = await response.json();
        if (!controller.signal.aborted) setResults(data);
      } catch {
        // Suggestions are optional. A failed lookup must never block manual entry.
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [prefix]);

  if (!results.length) return null;
  return <div className={styles.suggestions} role="group" aria-label="Previous purchases">
    {results.map((item) => <button key={item.notes} type="button" onClick={() => onSelect(item)}>
      <AppIcon name="history" size={17} />
      <span>{item.notes}</span>
      <small>{item.scope === "business" ? "Business" : EXPENSE_GROUP_LABELS[item.expense_group || "usual"]}
        {!amountsHidden && " · $" + Number(item.amount).toFixed(2)}</small>
    </button>)}
  </div>;
}
