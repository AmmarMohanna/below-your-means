"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";

import BottomNav from "@/components/BottomNav";
import AppHeader from "@/components/AppHeader";
import NotificationSettings from "@/components/NotificationSettings";
import { disablePushOnLogout } from "@/lib/push-client";

import styles from "./settings.module.css";

const historyLabels = {
  transactions: "Entry",
  current_money: "Current money",
  expected_money: "Expected income",
  payables: "Payable",
  recurring: "Recurring payment",
  projects: "Project",
  long_term_savings: "Current savings",
  savings_plan: "Savings goal",
  savings_plan_items: "Savings plan amount",
  metals: "Metal holdings",
  prayers: "Prayer and fasting counters",
  gym_payments: "Training payment",
  gym_sessions: "Training day",
  reminders: "Reminder",
};

function formatHistoryTitle(entry) {
  const record = entry.after || entry.before || {};

  if (entry.table_name === "transactions") {
    return record.notes || record.category || "Entry";
  }

  if (entry.table_name === "current_money") {
    return record.location || "Current money";
  }

  if (entry.table_name === "expected_money" || entry.table_name === "payables") {
    return record.source || "Scheduled item";
  }

  if (entry.table_name === "recurring") {
    return record.target || "Recurring payment";
  }

  if (entry.table_name === "projects") {
    return record.description || "Project";
  }

  if (entry.table_name === "long_term_savings") {
    return "Current savings";
  }

  if (entry.table_name === "savings_plan") {
    return "Savings goal";
  }

  if (entry.table_name === "savings_plan_items") {
    return record.source || "Savings plan amount";
  }

  if (entry.table_name === "gym_payments" || entry.table_name === "gym_sessions") {
    return record.notes || record.date || historyLabels[entry.table_name];
  }

  if (entry.table_name === "reminders") {
    return record.title || "Reminder";
  }

  return historyLabels[entry.table_name] || entry.table_name.replaceAll("_", " ");
}

function formatHistoryMeta(entry) {
  const action = { create: "Added", update: "Updated", delete: "Deleted" }[entry.action] || entry.action;
  return `${action} • ${historyLabels[entry.table_name] || entry.table_name.replaceAll("_", " ")}`;
}

export default function Settings() {
  const router = useRouter();
  const [exporting, setExporting] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [importMessage, setImportMessage] = useState("");
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [undoingId, setUndoingId] = useState(null);
  const [expandedHistoryIds, setExpandedHistoryIds] = useState([]);
  const [notificationBusy, setNotificationBusy] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const [exportError, setExportError] = useState("");
  const [backupError, setBackupError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [undoError, setUndoError] = useState("");
  const [importFailed, setImportFailed] = useState(false);
  const dataActionRef = useRef(false);
  const undoingRef = useRef(false);
  const fileInputRef = useRef(null);
  const dataBusy = exporting || downloadingBackup || importing;

  const fetchHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const response = await fetch("/api/history?limit=8");
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login");
          return;
        }
        throw new Error("Failed to fetch history");
      }

      setHistory(await response.json());
    } catch (error) {
      console.error("History error:", error);
      setHistoryError("Could not load recent changes.");
    } finally {
      setLoadingHistory(false);
    }
  }, [router]);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  const toggleExpandedHistory = (id) => {
    setExpandedHistoryIds((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]
    );
  };

  const handleExportData = async () => {
    if (dataActionRef.current || undoingRef.current) return;
    dataActionRef.current = true;
    setExportError("");
    setExporting(true);

    try {
      const [transactionsRes, accountsRes, metalsRes, savingsPlanRes, lifestyleRes, remindersRes] =
        await Promise.all([
        fetch("/api/transactions"),
        fetch("/api/accounts"),
        fetch("/api/metals"),
        fetch("/api/savings-plan"),
        fetch("/api/lifestyle"),
        fetch("/api/reminders"),
      ]);

      if ([transactionsRes, accountsRes, metalsRes, savingsPlanRes, lifestyleRes, remindersRes].some((response) => !response.ok)) {
        throw new Error("Could not load all export data");
      }

      const transactions = await transactionsRes.json();
      const accounts = accountsRes.ok ? await accountsRes.json() : {};
      const metals = metalsRes.ok ? await metalsRes.json() : {};
      const savingsPlan = savingsPlanRes.ok ? await savingsPlanRes.json() : {};
      const lifestyle = lifestyleRes.ok ? await lifestyleRes.json() : {};
      const reminders = remindersRes.ok ? await remindersRes.json() : [];

      const workbook = XLSX.utils.book_new();

      const transactionsData = [
        ["Date", "Category", "Type", "Scope", "Expense group", "Amount", "Notes"],
        ...transactions.map((transaction) => [
          transaction.date,
          transaction.category,
          transaction.type,
          transaction.scope || "personal",
          transaction.type === "expense" && transaction.scope !== "business" ? transaction.expense_group || "usual" : "",
          transaction.amount,
          transaction.notes || "",
        ]),
      ];
      XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet(transactionsData),
        "Transactions"
      );

      if (accounts.currentMoney?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Location", "Amount", "Notes"],
            ...accounts.currentMoney.map((item) => [item.location, item.amount, item.notes || ""]),
          ]),
          "Current Money"
        );
      }

      if (accounts.projects?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Description", "Estimated Amount", "Date", "Rank"],
            ...accounts.projects.map((item, index) => [
              item.description,
              item.estimated_amount,
              item.target_date || "",
              item.sort_order ?? index,
            ]),
          ]),
          "Projects"
        );
      }

      if (accounts.expectedMoney?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Source", "Expected Date", "Amount", "Notes"],
            ...accounts.expectedMoney.map((item) => [
              item.source,
              item.expected_date,
              item.amount,
              item.notes || "",
            ]),
          ]),
          "Expected Money"
        );
      }

      if (accounts.payables?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Pay To", "Due Date", "Amount", "Notes"],
            ...accounts.payables.map((item) => [item.source, item.pay_date, item.amount, item.notes || ""]),
          ]),
          "Payables"
        );
      }

      if (accounts.recurring?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Target", "Type", "Amount", "Last Paid"],
            ...accounts.recurring.map((item) => [item.target, item.type, item.amount, item.last_paid_date || ""]),
          ]),
          "Recurring Monthly"
        );
      }

      if (metals.holdings) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Metal", "Quantity", "Unit", "Price Per Unit", "Total Value"],
            [
              "Gold 24K",
              metals.holdings.gold_24k_grams,
              "grams",
              `$${metals.prices?.gold_24k_per_gram?.toFixed(2) || 0}`,
              `$${metals.values?.gold_24k?.toFixed(2) || 0}`,
            ],
            [
              "Gold 21K",
              metals.holdings.gold_21k_grams,
              "grams",
              `$${metals.prices?.gold_21k_per_gram?.toFixed(2) || 0}`,
              `$${metals.values?.gold_21k?.toFixed(2) || 0}`,
            ],
            [
              "Silver",
              metals.holdings.silver_kg,
              "kg",
              `$${metals.prices?.silver_per_kg?.toFixed(2) || 0}`,
              `$${metals.values?.silver?.toFixed(2) || 0}`,
            ],
            [],
            ["Total Metal Value", "", "", "", `$${metals.values?.total?.toFixed(2) || 0}`],
          ]),
          "Metals"
        );
      }

      if (metals.longTermSavings) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Account", "Amount"],
            ["Current cash savings", metals.longTermSavings.cash_savings_amount || 0],
            ["Metals", metals.values?.total || 0],
            ["Current savings (excluding pension)", metals.longTermSavings.total || 0],
            ["Upcoming savings plan", savingsPlan.summary?.planned || 0],
            [
              "Planned savings (excluding pension)",
              (metals.longTermSavings.total || 0) + (savingsPlan.summary?.planned || 0),
            ],
            [],
            ["Pension — excluded from savings totals", ""],
            ["AUB Pension", metals.longTermSavings.aub_pension_amount || 0],
          ]),
          "Savings"
        );
      }

      if (savingsPlan.items?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Source", "Planned Date", "Amount", "Notes"],
            ...savingsPlan.items.map((item) => [
              item.source,
              item.planned_date || "",
              item.amount,
              item.notes || "",
            ]),
          ]),
          "Saving Plan"
        );
      }

      if (lifestyle.prayers) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Prayer", "Missed Count"],
            ["Soboh (صبح)", lifestyle.prayers.soboh || 0],
            ["Dohor (ظهر)", lifestyle.prayers.dohor || 0],
            ["Aaser (عصر)", lifestyle.prayers.aaser || 0],
            ["Maghreb (مغرب)", lifestyle.prayers.maghreb || 0],
            ["Ishaa (عشاء)", lifestyle.prayers.ishaa || 0],
            ["Ayaat (آيات)", lifestyle.prayers.ayaat || 0],
            [],
            ["Fasting (صيام)", lifestyle.prayers.fasting || 0],
          ]),
          "Prayers"
        );
      }

      if (lifestyle.gymPayments?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Date", "Sessions", "Notes"],
            ...lifestyle.gymPayments.map((item) => [item.date, item.sessions, item.notes || ""]),
          ]),
          "Gym Payments"
        );
      }

      if (lifestyle.gymSessions?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Date", "Notes"],
            ...lifestyle.gymSessions.map((item) => [item.date, item.notes || ""]),
          ]),
          "Gym Sessions"
        );
      }

      if (reminders.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Title", "Interval (hours)", "Next Due At", "Last Done At", "Active"],
            ...reminders.map((item) => [
              item.title || "",
              item.interval_hours || 0,
              item.next_due_at || "",
              item.last_done_at || "",
              item.is_active ? "Yes" : "No",
            ]),
          ]),
          "Reminders"
        );
      }

      XLSX.writeFile(
        workbook,
        `belowyourmeans-export-${new Date().toISOString().split("T")[0]}.xlsx`
      );
    } catch (error) {
      console.error("Export error:", error);
      setExportError("Could not create a complete export. Try again.");
    } finally {
      setExporting(false);
      dataActionRef.current = false;
    }
  };

  const handleDownloadBackup = async () => {
    if (dataActionRef.current || undoingRef.current) return;
    dataActionRef.current = true;
    setBackupError("");
    setDownloadingBackup(true);

    try {
      const response = await fetch("/api/backup");
      if (!response.ok) {
        throw new Error("Failed to download backup");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `belowyourmeans-d1-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Backup download error:", error);
      setBackupError("Could not download the backup. Try again.");
    } finally {
      setDownloadingBackup(false);
      dataActionRef.current = false;
    }
  };

  const handleImport = async () => {
    if (!selectedFile || dataActionRef.current || undoingRef.current) return;

    const confirmed = window.confirm(
      "This will replace the current app data with the selected Excel export. Export Excel or download a backup first if you want an extra rollback point. Continue?"
    );

    if (!confirmed) return;

    dataActionRef.current = true;
    setImporting(true);
    setImportMessage("");
    setImportFailed(false);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch("/api/import", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        throw new Error("Import failed");
      }

      const result = await response.json();
      if (result.success !== true) throw new Error("Restore was not confirmed");
      setImportMessage("Restore complete.");
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await fetchHistory();
      router.refresh();
    } catch (error) {
      console.error("Import error:", error);
      setImportFailed(true);
      setImportMessage("Restore could not be completed. Check your data before trying again.");
    } finally {
      setImporting(false);
      dataActionRef.current = false;
    }
  };

  const handleLogout = async () => {
    if (loggingOut || notificationBusy) return;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await disablePushOnLogout();
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Could not log out. Please try again.");
      router.push("/login");
      router.refresh();
    } catch (error) {
      setLogoutError(`${error.message || "Could not stop notifications on this device."} You are still logged in.`);
    } finally {
      setLoggingOut(false);
    }
  };

  const handleUndo = async (auditId) => {
    if (undoingRef.current || dataActionRef.current) return;
    undoingRef.current = true;
    setUndoError("");
    setUndoingId(auditId);

    try {
      const response = await fetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auditId }),
      });

      if (!response.ok) {
        throw new Error("Failed to undo change");
      }

      await fetchHistory();
    } catch (error) {
      console.error("Undo error:", error);
      setUndoError("Could not confirm the undo. Reload recent changes before trying again.");
    } finally {
      setUndoingId(null);
      undoingRef.current = false;
    }
  };

  return (
    <main className={styles.container}>
      <AppHeader title="Settings" />

      <section className={styles.section}>
        <h2 className={styles.groupTitle}>Notifications</h2>
        <NotificationSettings onBusyChange={setNotificationBusy} disabled={loggingOut} />

        <h2 className={styles.groupTitle}>Data</h2>
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Excel export</h2>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={handleExportData}
              disabled={dataBusy || undoingId !== null}
            >
              {exporting ? "Preparing…" : "Export Excel"}
            </button>
          </div>
          {exportError && <p className={styles.actionError} role="alert">{exportError}</p>}
        </div>

        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Data backup</h2>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={handleDownloadBackup}
              disabled={dataBusy || undoingId !== null}
            >
              {downloadingBackup ? "Creating…" : "Download JSON"}
            </button>
          </div>
          {backupError && <p className={styles.actionError} role="alert">{backupError}</p>}
        </div>

        <details className={styles.card}>
          <summary className={styles.disclosure}>Restore from Excel</summary>
          <div className={styles.disclosureContent}>
          <label className={styles.uploadField}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              aria-label="Excel file to restore"
              disabled={dataBusy || undoingId !== null}
              onChange={(event) => { setSelectedFile(event.target.files?.[0] || null); setImportMessage(""); }}
            />
            <span>{selectedFile ? selectedFile.name : "Choose Excel file"}</span>
          </label>

          <div className={styles.cardActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={handleImport}
              disabled={!selectedFile || dataBusy || undoingId !== null}
            >
              {importing ? "Restoring…" : "Restore workbook"}
            </button>
          </div>

          {importMessage ? <p className={importFailed ? styles.actionError : styles.importMessage} role={importFailed ? "alert" : "status"}>{importMessage}</p> : null}
          </div>
        </details>

        <h2 className={styles.groupTitle}>History</h2>
        <details className={styles.card}>
          <summary className={styles.disclosure}>Recent changes</summary>
          <div className={styles.disclosureContent}>
          {(historyError || undoError) && <div className={styles.historyError} role="alert">
            <p>{historyError || undoError}</p>
            <button type="button" className={styles.secondaryButton} disabled={loadingHistory || undoingId !== null} onClick={() => { setUndoError(""); fetchHistory(); }}>Reload recent changes</button>
          </div>}

          <div className={styles.historyList}>
            {loadingHistory ? (
              <div className={styles.emptyState} role="status">Loading recent changes…</div>
            ) : historyError ? null : history.length === 0 ? (
              <div className={styles.emptyState}>No recent changes.</div>
            ) : (
              history.map((entry) => (
                <div
                  key={entry.id}
                  className={`${styles.historyRow} ${
                    expandedHistoryIds.includes(entry.id) ? styles.historyRowExpanded : ""
                  }`}
                >
                  <button
                    type="button"
                    className={styles.historyToggle}
                    onClick={() => toggleExpandedHistory(entry.id)}
                    aria-expanded={expandedHistoryIds.includes(entry.id)}
                  >
                    <div className={styles.historyText}>
                      <strong>{formatHistoryTitle(entry)}</strong>
                      <span>
                        {formatHistoryMeta(entry)} • {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </div>
                    <span className={styles.historyReveal}>
                      {expandedHistoryIds.includes(entry.id) ? "Hide" : "Details"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => handleUndo(entry.id)}
                    disabled={undoingId !== null || dataBusy || Boolean(undoError)}
                  >
                    {undoingId === entry.id ? "Undoing…" : "Undo"}
                  </button>
                  {expandedHistoryIds.includes(entry.id) ? (
                    <div className={styles.historyDetail}>
                      <strong>{formatHistoryTitle(entry)}</strong>
                      <span>
                        {formatHistoryMeta(entry)} • {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
          </div>
        </details>

        <h2 className={styles.groupTitle}>Account</h2>
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Log out</h2>
            <button type="button" className={styles.dangerButton} onClick={handleLogout} disabled={loggingOut || notificationBusy}>
              {loggingOut ? "Logging out…" : "Log out"}
            </button>
          </div>
          {logoutError && <p className={styles.logoutError} role="alert">{logoutError}</p>}
        </div>
      </section>

      <BottomNav active="settings" />
    </main>
  );
}
