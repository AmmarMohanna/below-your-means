"use client";

import { useEffect } from "react";

import { getPushConfig, getPushSupport, savePushSubscription, subscriptionMatchesKey } from "@/lib/push-client";

export default function PushRegistrationSync({ active }) {
  useEffect(() => {
    if (!active || getPushSupport().status !== "supported") return;
    let cancelled = false;
    let currentRequest = null;

    async function sync() {
      if (cancelled || currentRequest || document.visibilityState !== "visible" || Notification.permission !== "granted") return;
      const controller = new AbortController();
      currentRequest = controller;
      const stopped = () => cancelled || controller.signal.aborted;
      try {
        // Refresh only a subscription that this device already enabled.
        // Creating or resetting a subscription remains an explicit Settings action.
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (stopped() || !registration?.pushManager) return;
        const subscription = await registration.pushManager.getSubscription();
        if (stopped() || !subscription) return;
        const config = await getPushConfig({ signal: controller.signal });
        if (stopped() || !config.enabled || !subscriptionMatchesKey(subscription, config.publicKey)) return;
        // Another tab can disable this subscription while config is loading.
        const current = await registration.pushManager.getSubscription();
        if (stopped() || Notification.permission !== "granted" || current?.endpoint !== subscription.endpoint) return;
        if (!subscriptionMatchesKey(current, config.publicKey)) return;
        await savePushSubscription(current, { signal: controller.signal });
      } catch {
        // Settings reports setup failures. Background refresh must stay silent.
      } finally {
        if (currentRequest === controller) currentRequest = null;
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") sync();
      else {
        currentRequest?.abort();
        currentRequest = null;
      }
    }

    sync();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      currentRequest?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active]);

  return null;
}
