"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  decodeVapidPublicKey,
  getPushConfig,
  getPushSupport,
  preparePushRegistration,
  removePushSubscription,
  savePushSubscription,
  sendTestPush,
  subscriptionMatchesKey,
} from "@/lib/push-client";

import styles from "./notification-settings.module.css";

const statusLabels = {
  loading: "Checking this device",
  install: "Home Screen app required",
  insecure: "Secure connection required",
  unsupported: "Not supported on this device",
  unconfigured: "Setup required",
  denied: "Blocked on this device",
  off: "Off on this device",
  enabled: "On for this device",
  outdated: "Connection update required",
  error: "Could not check this device",
};

export default function NotificationSettings({ onBusyChange, disabled = false }) {
  const [status, setStatus] = useState("loading");
  const [support, setSupport] = useState(null);
  const [config, setConfig] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [retry, setRetry] = useState(0);
  const registrationRef = useRef(null);
  const operationRef = useRef(false);

  useEffect(() => {
    onBusyChange?.(status === "loading" || Boolean(busy));
  }, [busy, onBusyChange, status]);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      setStatus("loading");
      setError("");
      setSessionExpired(false);
      const available = getPushSupport();
      setSupport(available);
      if (available.status !== "supported") {
        setStatus(available.status);
        return;
      }
      try {
        const setup = await getPushConfig();
        if (cancelled) return;
        setConfig(setup);
        const registration = setup.enabled
          ? await preparePushRegistration()
          : await navigator.serviceWorker.getRegistration("/");
        if (cancelled) return;
        registrationRef.current = registration;
        const current = registration?.pushManager ? await registration.pushManager.getSubscription() : null;
        if (cancelled) return;
        setSubscription(current);
        if (!setup.enabled) {
          setStatus("unconfigured");
        } else if (Notification.permission === "denied") {
          setStatus("denied");
        } else if (current && !subscriptionMatchesKey(current, setup.publicKey)) {
          setStatus("outdated");
        } else if (current && Notification.permission === "granted") {
          await savePushSubscription(current);
          if (!cancelled) setStatus("enabled");
        } else {
          setStatus("off");
        }
      } catch (failure) {
        if (!cancelled) {
          setStatus("error");
          setError(failure.message || "Could not check notification settings. Please try again.");
          setSessionExpired(failure.status === 401);
        }
      }
    }
    check();
    return () => { cancelled = true; };
  }, [retry]);

  const runAction = async (name, action) => {
    if (operationRef.current || disabled) return;
    operationRef.current = true;
    setBusy(name);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setError(failure.message || "Could not update notifications. Please try again.");
      setSessionExpired(failure.status === 401);
    } finally {
      operationRef.current = false;
      setBusy("");
    }
  };

  const enable = () => runAction("enable", async () => {
    const registration = registrationRef.current;
    if (!registration || !config?.enabled) throw new Error("Check notification settings again before enabling reminders.");
    // subscribe() requests notification permission when needed. Keep it directly
    // in this click stack so iOS receives the original user activation.
    const pendingSubscription = registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeVapidPublicKey(config.publicKey),
    });
    let selected;
    try {
      selected = await pendingSubscription;
    } catch (failure) {
      if (failure.name !== "NotAllowedError") throw failure;
      const permission = Notification.permission;
      setStatus(permission === "denied" ? "denied" : "off");
      if (permission !== "denied") setNotice("Notifications remain off.");
      return;
    }
    setSubscription(selected);
    await savePushSubscription(selected);
    setStatus("enabled");
    setNotice("Reminder notifications are enabled on this device.");
  });

  const disable = () => runAction("disable", async () => {
    await removePushSubscription(subscription);
    setSubscription(null);
    setStatus(config?.enabled ? (Notification.permission === "denied" ? "denied" : "off") : "unconfigured");
    setNotice(status === "outdated"
      ? "Connection reset."
      : "Reminder notifications are off on this device.");
  });

  const test = () => runAction("test", async () => {
    await sendTestPush(subscription);
    setNotice("Test notification sent.");
  });

  const locked = Boolean(busy) || disabled || status === "loading";
  return (
    <section id="notifications" className={styles.card} aria-labelledby="notifications-title" aria-busy={locked}>
      <div className={styles.header}>
        <span className={styles.bell} aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg></span>
        <h2 id="notifications-title">Reminder notifications</h2>
        <span className={`${styles.status} ${status === "enabled" ? styles.enabled : ""}`}>{statusLabels[status]}</span>
      </div>
      {status === "install" && <p>Safari → Share → Add to Home Screen.</p>}
      {status === "insecure" && <p>Notifications require HTTPS.</p>}
      {status === "unsupported" && <p>{support?.isIOS
        ? "Update iOS or iPadOS to version 16.4 or later, then reopen this Home Screen app."
        : "This browser cannot receive reminder notifications. Use a browser that supports Web Push."}</p>}
      {status === "unconfigured" && <p>Notifications are not configured.</p>}
      {status === "denied" && <p>{support?.isIOS
        ? "Allow notifications in device Settings → Notifications → BelowYourMeans."
        : "Allow notifications for this site in your browser settings."}</p>}
      {status === "outdated" && <p>Reset the notification connection.</p>}
      <div className={styles.actions}>
        {status === "off" && <button type="button" className={styles.primaryButton} onClick={enable} disabled={locked}>
          {busy === "enable" ? "Enabling…" : "Enable reminders"}
        </button>}
        {status === "enabled" && <button type="button" className={styles.primaryButton} onClick={test} disabled={locked}>
          {busy === "test" ? "Sending…" : "Send test notification"}
        </button>}
        {subscription && <button type="button" className={styles.secondaryButton} onClick={disable} disabled={locked}>
          {busy === "disable" ? "Disabling…" : status === "outdated" ? "Reset notification connection" : "Disable on this device"}
        </button>}
        {["denied", "error", "unconfigured", "unsupported"].includes(status) && !sessionExpired &&
          <button type="button" className={styles.secondaryButton} onClick={() => { setNotice(""); setRetry((value) => value + 1); }} disabled={locked}>Check again</button>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {sessionExpired && <Link className={styles.loginLink} href="/login">Sign in</Link>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
