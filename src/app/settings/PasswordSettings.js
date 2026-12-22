"use client";

import { useEffect, useState } from "react";
import AppIcon from "@/components/AppIcon";
import styles from "./settings.module.css";

export default function PasswordSettings() {
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/auth/check", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => setEnabled(data.passwordChange))
      .catch(() => setEnabled(false));
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const { currentPassword, newPassword, confirmation } = Object.fromEntries(new FormData(form));
    setSaved(false);
    if (newPassword !== confirmation) return setError("The new passwords do not match.");
    setError("");
    setSaving(true);
    try {
      const response = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (response.redirected) return setError("Sign in again.");
      const result = await response.json();
      if (!response.ok || !result.success) return setError(result.error || "Could not change password.");
      form.reset();
      setSaved(true);
    } catch {
      setError("Could not confirm the change. Check your connection.");
    } finally {
      setSaving(false);
    }
  }

  if (!enabled) return null;
  return (
    <details className={styles.card}>
      <summary className={styles.disclosure}>
        <span className={styles.cardIcon} aria-hidden="true"><AppIcon name="lock" size={19} /></span>
        <span className={styles.disclosureText}>Change password</span>
      </summary>
      <form className={styles.disclosureContent} onSubmit={submit} onInput={() => { setError(""); setSaved(false); }}>
        <label className={styles.passwordField}>Current password
          <input type="password" name="currentPassword" autoComplete="current-password" required />
        </label>
        <label className={styles.passwordField}>New password
          <input type="password" name="newPassword" autoComplete="new-password" minLength={12} maxLength={128} required aria-describedby="password-length" />
        </label>
        <p id="password-length" className={styles.importMessage}>Use 12 to 128 characters. This change signs you out on other devices.</p>
        <label className={styles.passwordField}>Confirm new password
          <input type="password" name="confirmation" autoComplete="new-password" minLength={12} maxLength={128} required />
        </label>
        {error && <p className={styles.actionError} role="alert">{error}</p>}
        {saved && <p className={styles.importMessage} role="status">Password changed. If you use notifications, enable them again.</p>}
        <div className={styles.cardActions}>
          <button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? "Saving…" : "Save password"}</button>
        </div>
      </form>
    </details>
  );
}
