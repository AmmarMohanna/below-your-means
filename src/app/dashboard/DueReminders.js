import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AppIcon from "@/components/AppIcon";
import styles from "./dashboard.module.css";

export default function DueReminders({ now }) {
  const [reminders, setReminders] = useState([]);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  const request = useRef(null);
  const router = useRouter();
  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch("/api/reminders", { cache: "no-store", signal: controller.signal });
      if (response.status === 401) return router.push("/login");
      if (!response.ok) throw new Error();
      const items = await response.json();
      if (!controller.signal.aborted) {
        setReminders(items);
        setError("");
      }
    } catch {
      if (!controller.signal.aborted) setError("Could not load reminders.");
    }
  }, [router]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) load(); };
    load();
    document.addEventListener("visibilitychange", refresh);
    return () => { request.current?.abort(); document.removeEventListener("visibilitychange", refresh); };
  }, [load]);

  async function update(item, action) {
    if (pending) return;
    setPending(item.id);
    try {
      const response = await fetch("/api/reminders", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action, dueAt: item.next_due_at, minutes: 15 }),
      });
      if (response.status === 401) return router.push("/login");
      if (!response.ok && response.status !== 409) throw new Error();
      await load();
    } catch {
      setError("Could not confirm the change. Reload reminders.");
    } finally { setPending(null); }
  }

  const due = reminders.filter(item => item.is_active && Date.parse(item.next_due_at) <= now);
  if (!due.length && !error) return null;
  return <section className={styles.reminderPanel} aria-label="Due reminders">
    <div className={styles.reminderTitle}><AppIcon name="bell" size={18} />Due now</div>
    {error && <div className={styles.error} role="alert">{error}<button onClick={load}>Reload</button></div>}
    {due.map(item => <div key={item.id} className={styles.reminderItem}>
      <span>{item.title}</span>
      <div className={styles.reminderActions}>
        <button disabled={pending !== null} onClick={() => update(item, "snooze")}>Snooze 15 min</button>
        <button disabled={pending !== null} onClick={() => update(item, "done")}>Done</button>
      </div>
    </div>)}
  </section>;
}
