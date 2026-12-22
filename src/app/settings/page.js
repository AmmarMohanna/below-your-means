"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";

import BottomNav from "@/components/BottomNav";
import AppHeader from "@/components/AppHeader";
import AppIcon from "@/components/AppIcon";
import NotificationSettings from "@/components/NotificationSettings";
import { disablePushOnLogout } from "@/lib/push-client";

import PasswordSettings from "./PasswordSettings";
import HistoryDetails, { formatHistoryMeta, formatHistoryTitle } from "./HistoryDetails";
import styles from "./settings.module.css";

const HISTORY_PAGE_SIZE = 8;

export default function Settings() {
  const router = useRouter();
  const [exporting, setExporting] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [importMessage, setImportMessage] = useState("");
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState("recent");
  const [hasOlderHistory, setHasOlderHistory] = useState(false);
  const [undoingId, setUndoingId] = useState(null);
  const [expandedHistoryIds, setExpandedHistoryIds] = useState([]);
  const [notificationBusy, setNotificationBusy] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const [exportError, setExportError] = useState("");
  const [backupError, setBackupError] = useState("");
  const [historyError, setHistoryError] = useState(null);
  const [undoError, setUndoError] = useState(null);
  const [importFailed, setImportFailed] = useState(false);
  const dataActionRef = useRef(false);
  const undoingRef = useRef(false);
  const historyRequestRef = useRef(null);
  const fileInputRef = useRef(null);
  const dataBusy = exporting || downloadingBackup || importing;

  const fetchHistory = useCallback(async (before) => {
    if (before && historyRequestRef.current) return;
    historyRequestRef.current?.abort();
    const request = new AbortController();
    historyRequestRef.current = request;
    setLoadingHistory(before ? "older" : "recent");
    setHistoryError(null);

    try {
      const query = new URLSearchParams({ limit: String(HISTORY_PAGE_SIZE) });
      if (before) query.set("before", String(before));
      const response = await fetch(`/api/history?${query}`, { signal: request.signal });
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login");
          return;
        }
        throw new Error("Failed to fetch history");
      }

      const entries = await response.json();
      if (request.signal.aborted) return;
      if (!Array.isArray(entries)) throw new Error("Invalid history response");
      setHistory((previous) => before ? [...previous, ...entries] : entries);
      setHasOlderHistory(entries.length === HISTORY_PAGE_SIZE);
    } catch (error) {
      if (request.signal.aborted) return;
      console.error("History error:", error);
      setHistoryError({ before, message: before ? "Could not load older changes." : "Could not load recent changes." });
    } finally {
      if (historyRequestRef.current === request) {
        historyRequestRef.current = null;
        setLoadingHistory(null);
      }
    }
  }, [router]);

  useEffect(() => {
    fetchHistory();
    return () => {
      historyRequestRef.current?.abort();
      historyRequestRef.current = null;
    };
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
        ["Date", "Category", "Type", "Scope", "Expense group", "Amount", "Notes", "Account ID"],
        ...transactions.map((transaction) => [
          transaction.date,
          transaction.category,
          transaction.type,
          transaction.scope || "personal",
          transaction.type === "expense" && transaction.scope !== "business" ? transaction.expense_group || "usual" : "",
          transaction.amount,
          transaction.notes || "",
          transaction.account_id ?? "",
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
            ["Location", "Amount", "Notes", "Account ID"],
            ...accounts.currentMoney.map((item) => [item.location, item.amount, item.notes || "", item.id]),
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
            ["Source", "Expected Date", "Amount", "Notes", "Series ID", "Repeat Frequency", "Expected ID"],
            ...accounts.expectedMoney.map((item) => [
              item.source,
              item.expected_date,
              item.amount,
              item.notes || "",
              item.series_id ?? "",
              item.series_frequency ?? "",
              item.id == null ? "" : String(item.id),
            ]),
          ]),
          "Expected Money"
        );
      }

      if (accounts.payables?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Pay To", "Due Date", "Amount", "Notes", "Expense group", "Scope", "Series ID", "Repeat Frequency"],
            ...accounts.payables.map((item) => [
              item.source, item.pay_date, item.amount, item.notes || "", item.expense_group ?? "usual",
              item.scope ?? "personal", item.series_id ?? "", item.series_frequency ?? "",
            ]),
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

      const cashSavingsLocations = metals.longTermSavings?.cash_savings_locations;
      if (cashSavingsLocations?.length) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Location", "Amount"],
            ...cashSavingsLocations.map(({ location, amount }) => [location, amount]),
          ]),
          "Cash Savings Locations"
        );
      }

      if (savingsPlan.items?.length > 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([
            ["Source", "Planned Date", "Amount", "Notes", "Expected ID"],
            ...savingsPlan.items.map((item) => [
              item.source,
              item.planned_date || "",
              item.amount,
              item.notes || "",
              item.expected_money_id == null ? "" : String(item.expected_money_id),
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
    if (undoingRef.current || dataActionRef.current || historyRequestRef.current) return;
    undoingRef.current = true;
    setUndoError(null);
    setUndoingId(auditId);

    try {
      const response = await fetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auditId }),
      });

      if (response.status === 409) {
        const result = await response.json().catch(() => null);
        setUndoError({ message: result?.error || "Could not undo this change.", uncertain: false });
        return;
      }

      if (!response.ok) {
        throw new Error("Failed to undo change");
      }

      const result = await response.json();
      if (result.success !== true) throw new Error("Undo was not confirmed");
      setHistory((previous) => previous.map((entry) => entry.id === auditId ? { ...entry, undone: true } : entry));
    } catch (error) {
      console.error("Undo error:", error);
      setUndoError({ message: "Could not confirm the undo. Reload recent changes before trying again.", uncertain: true });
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
            <span className={styles.cardIcon} aria-hidden="true"><AppIcon name="download" size={19} /></span>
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
            <span className={styles.cardIcon} aria-hidden="true"><AppIcon name="lock" size={19} /></span>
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
          <summary className={styles.disclosure}><span className={styles.cardIcon} aria-hidden="true"><AppIcon name="upload" size={19} /></span><span className={styles.disclosureText}>Restore from Excel</span></summary>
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
          <summary className={styles.disclosure}><span className={styles.cardIcon} aria-hidden="true"><AppIcon name="history" size={19} /></span><span className={styles.disclosureText}>Recent changes</span></summary>
          <div className={styles.disclosureContent}>
            {(undoError || (historyError && !historyError.before)) && <div className={styles.historyError} role="alert">
              <p>{undoError?.message || historyError.message}</p>
              <button type="button" className={styles.secondaryButton} disabled={Boolean(loadingHistory) || undoingId !== null} onClick={() => { setUndoError(null); fetchHistory(); }}>Reload recent changes</button>
            </div>}

            <div className={styles.historyList}>
              {loadingHistory === "recent" ? (
                <div className={styles.emptyState} role="status">Loading recent changes…</div>
              ) : historyError && !historyError.before ? null : history.length === 0 ? (
                <div className={styles.emptyState}>No recent changes.</div>
              ) : (
                history.map((entry) => {
                  const expanded = expandedHistoryIds.includes(entry.id);
                  return (
                    <div key={entry.id} className={styles.historyRow}>
                      <button
                        type="button"
                        className={styles.historyToggle}
                        onClick={() => toggleExpandedHistory(entry.id)}
                        aria-expanded={expanded}
                        aria-controls={expanded ? `history-details-${entry.id}` : undefined}
                      >
                        <div className={styles.historyText}>
                          <strong>{formatHistoryTitle(entry)}</strong>
                          <span className={entry.series_count || entry.operation ? styles.historyGroupMeta : undefined}>
                            {formatHistoryMeta(entry)} • {new Date(entry.created_at).toLocaleString()}
                          </span>
                        </div>
                        <span className={styles.historyReveal}>{expanded ? "Hide" : "Details"}</span>
                      </button>
                      {entry.undone || entry.undoable === false ? (
                        <span className={styles.historyStatus}>{entry.undone ? "Undone" : "Undo unavailable"}</span>
                      ) : (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => handleUndo(entry.id)}
                          disabled={undoingId !== null || dataBusy || Boolean(loadingHistory) || Boolean(undoError?.uncertain)}
                        >
                          {undoingId === entry.id ? "Undoing…" : entry.series_count ? "Undo series" : "Undo"}
                        </button>
                      )}
                      {expanded && <HistoryDetails entry={entry} />}
                    </div>
                  );
                })
              )}
            </div>
            {hasOlderHistory && loadingHistory !== "recent" && (!historyError || historyError.before) && (
              <div className={styles.historyOlder}>
                {historyError?.before && <p className={styles.actionError} role="alert">{historyError.message}</p>}
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={Boolean(loadingHistory) || undoingId !== null || dataBusy}
                  onClick={() => fetchHistory(history.at(-1).id)}
                >
                  {loadingHistory === "older" ? "Loading older changes…" : historyError?.before ? "Retry older changes" : "Show older changes"}
                </button>
              </div>
            )}
          </div>
        </details>

        <h2 className={styles.groupTitle}>Account</h2>
        <PasswordSettings />
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <span className={`${styles.cardIcon} ${styles.cardIconDanger}`} aria-hidden="true"><AppIcon name="logout" size={19} /></span>
            <h2 className={styles.cardTitle}>Session</h2>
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
