"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";

import BottomNav from "@/components/BottomNav";
import AppHeader from "@/components/AppHeader";
import AppIcon from "@/components/AppIcon";
import { getTodayBeirut } from "@/lib/date";

import styles from "./lifestyle.module.css";

const PRAYERS = [
  { id: "soboh", name: "صبح", nameEn: "Soboh" },
  { id: "dohor", name: "ظهر", nameEn: "Dohor" },
  { id: "aaser", name: "عصر", nameEn: "Aaser" },
  { id: "maghreb", name: "مغرب", nameEn: "Maghreb" },
  { id: "ishaa", name: "عشاء", nameEn: "Ishaa" },
  { id: "ayaat", name: "آيات", nameEn: "Ayaat" },
];

export default function Lifestyle() {
  const [activeTab, setActiveTab] = useState("prayers");
  const [prayers, setPrayers] = useState({
    soboh: 0,
    dohor: 0,
    aaser: 0,
    maghreb: 0,
    ishaa: 0,
    ayaat: 0,
    fasting: 0,
  });
  const [gymSessions, setGymSessions] = useState([]);
  const [reminders, setReminders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState(null);
  const [notice, setNotice] = useState("");
  const [pendingAction, setPendingAction] = useState(null);
  const pendingActionRef = useRef(null);
  const reminderTitleRef = useRef(null);
  const reminderIntervalRef = useRef(null);
  const reminderAddRef = useRef(null);
  const sessionDateRef = useRef(null);
  const sessionAddRef = useRef(null);
  const returnFocusRef = useRef(null);
  const [showAddSession, setShowAddSession] = useState(false);
  const [showReminderForm, setShowReminderForm] = useState(false);
  const [editingReminderId, setEditingReminderId] = useState(null);
  const [sessionForm, setSessionForm] = useState({ date: "", notes: "" });
  const [reminderForm, setReminderForm] = useState({
    title: "",
    intervalValue: "1",
    intervalUnit: "days",
  });
  const router = useRouter();

  const fetchData = useCallback(async () => {
    setLoadError("");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const [lifestyleRes, remindersRes] = await Promise.all([
        fetch("/api/lifestyle", { signal: controller.signal }),
        fetch("/api/reminders", { signal: controller.signal }),
      ]);

      if (!lifestyleRes.ok || !remindersRes.ok) {
        const status = !lifestyleRes.ok ? lifestyleRes.status : remindersRes.status;
        if (status === 401) {
          router.push("/login");
          return;
        }
        throw new Error("Failed to fetch");
      }

      const result = await lifestyleRes.json();
      const remindersData = await remindersRes.json();

      if (result.prayers) {
        setPrayers(result.prayers);
      }
      setGymSessions(result.gymSessions || []);
      setReminders(remindersData || []);
      setHasLoaded(true);
    } catch (error) {
      console.error("Error:", error);
      setLoadError("Could not load Life. Please try again.");
    } finally {
      clearTimeout(timeout);
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!showReminderForm) return;
    reminderTitleRef.current?.focus({ preventScroll: true });
    reminderTitleRef.current?.scrollIntoView({ block: "nearest" });
  }, [showReminderForm, editingReminderId]);

  useEffect(() => {
    if (!showAddSession) return;
    sessionDateRef.current?.focus({ preventScroll: true });
    sessionDateRef.current?.scrollIntoView({ block: "nearest" });
  }, [showAddSession]);

  useEffect(() => {
    if (pendingAction || !returnFocusRef.current) return;
    returnFocusRef.current.focus({ preventScroll: true });
    returnFocusRef.current = null;
  }, [pendingAction, showReminderForm, showAddSession]);

  const runMutation = async (action, url, options, successMessage, onSuccess) => {
    if (pendingActionRef.current) return;
    pendingActionRef.current = action;
    setPendingAction(action);
    setActionError(null);
    setNotice("");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (response.status === 401) {
        router.push("/login");
        return;
      }
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) throw new Error("Unconfirmed change");
      onSuccess?.();
      setNotice(successMessage);
      await fetchData();
    } catch {
      setActionError({ scope: action.split(":")[0], message: "Could not confirm this change. Check the current values before trying again." });
      await fetchData();
    } finally {
      clearTimeout(timeout);
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  };

  const handlePrayerChange = async (prayer, delta) => {
    await runMutation(`prayer:${prayer}`, "/api/lifestyle", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "prayer", prayer, delta }),
      }, "Counter updated.");
  };

  const handleAddSession = async () => {
    if (!sessionForm.date) {
      setActionError({ scope: "gym", field: "date", message: "Choose a training date." });
      sessionDateRef.current?.focus();
      return;
    }
    await runMutation("gym:add", "/api/lifestyle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "gymSession",
          date: sessionForm.date,
          notes: sessionForm.notes,
        }),
      }, "Training day added.", () => {
        setSessionForm({ date: "", notes: "" });
        closeSessionForm();
      });
  };

  const handleQuickWorkout = async () => {
    await runMutation("gym:today", "/api/lifestyle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "gymSession",
          date: getTodayBeirut(),
          notes: "",
        }),
      }, "Training day added.");
  };

  const handleDeleteSession = async (id) => {
    await runMutation(`gym:delete:${id}`, `/api/lifestyle?type=gymSession&id=${id}`, {
        method: "DELETE",
      }, "Training day deleted.");
  };

  const parseIntervalHours = () => {
    const value = Number(reminderForm.intervalValue);
    if (!Number.isSafeInteger(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER / 24) return null;
    return reminderForm.intervalUnit === "days" ? value * 24 : value;
  };

  const resetReminderForm = () => {
    setReminderForm({ title: "", intervalValue: "1", intervalUnit: "days" });
    setEditingReminderId(null);
    setShowReminderForm(false);
    setActionError(null);
    returnFocusRef.current = reminderAddRef.current;
  };

  const closeSessionForm = () => {
    setShowAddSession(false);
    setActionError(null);
    returnFocusRef.current = sessionAddRef.current;
  };

  const handleSaveReminder = async () => {
    const title = reminderForm.title.trim();
    const intervalHours = parseIntervalHours();
    if (!title || !intervalHours) {
      setActionError({ scope: "reminder", field: !title ? "title" : "interval", message: !title ? "Enter a reminder title." : "Enter a whole number greater than zero." });
      (!title ? reminderTitleRef : reminderIntervalRef).current?.focus();
      return;
    }
    await runMutation("reminder:save", "/api/reminders", {
      method: editingReminderId ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editingReminderId ? {
            id: editingReminderId,
            action: "update",
            title,
            interval_hours: intervalHours,
            recalculate_from_now: true,
          } : { title, interval_hours: intervalHours }),
    }, editingReminderId ? "Reminder updated." : "Reminder added.", resetReminderForm);
  };

  const startEditReminder = (reminder) => {
    if (pendingActionRef.current) return;
    setActionError(null);
    if (showReminderForm && editingReminderId === reminder.id) {
      reminderTitleRef.current?.focus({ preventScroll: true });
      reminderTitleRef.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    const useDays = reminder.interval_hours % 24 === 0;
    setEditingReminderId(reminder.id);
    setReminderForm({
      title: reminder.title,
      intervalValue: String(useDays ? reminder.interval_hours / 24 : reminder.interval_hours),
      intervalUnit: useDays ? "days" : "hours",
    });
    setShowReminderForm(true);
  };

  const handleReminderAction = async (id, action) => {
    await runMutation(`reminder:${action}:${id}`, action === "delete" ? `/api/reminders?id=${id}` : "/api/reminders", action === "delete"
      ? { method: "DELETE" }
      : {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, action }),
        }, action === "delete" ? "Reminder deleted." : "Reminder updated.");
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return "";
    const date = new Date(`${dateStr}T12:00:00`);
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const formatReminderInterval = (hours) => {
    const usesDays = hours % 24 === 0;
    const count = usesDays ? hours / 24 : hours;
    const unit = usesDays ? "day" : "hour";
    return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
  };

  const formatReminderTime = (reminder) => {
    if (!reminder.is_active) return "Paused";

    const dueDate = new Date(reminder.next_due_at);
    const diffMs = dueDate.getTime() - Date.now();

    if (diffMs <= 0) return "Due now";

    const totalMinutes = Math.floor(diffMs / (1000 * 60));
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;

    if (days > 0) return `Next in ${days}d ${hours}h`;
    if (hours > 0) return `Next in ${hours}h ${minutes}m`;
    return `Next in ${minutes}m`;
  };

  const reminderIsDue = (reminder) => {
    return reminder.is_active && new Date(reminder.next_due_at).getTime() <= Date.now();
  };

  // Share of the current interval that has already passed, drawn as a ring.
  const reminderProgress = (reminder) => {
    if (!reminder.is_active) return 0;
    const span = Number(reminder.interval_hours) * 60 * 60 * 1000;
    const remaining = new Date(reminder.next_due_at).getTime() - Date.now();
    if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(remaining)) return 0;
    return Math.min(1, Math.max(0, 1 - remaining / span));
  };

  const today = getTodayBeirut();
  const trainingDates = new Set(gymSessions.map((session) => session.date));
  const trainedToday = trainingDates.has(today);
  const [currentYear, currentMonth, currentDay] = today.split("-").map(Number);
  const lastFourWeeksStart = new Date(
    Date.UTC(currentYear, currentMonth - 1, currentDay - 27)
  ).toISOString().slice(0, 10);
  const lastFourWeeksTrainingDays = [...trainingDates].filter(
    (date) => date >= lastFourWeeksStart && date <= today
  ).length;
  const lastFourWeeksWeeklyAverage = lastFourWeeksTrainingDays / 4;
  const yearStart = `${currentYear}-01-01`;
  const thisYearTrainingDays = [...trainingDates].filter(
    (date) => date >= yearStart && date <= today
  ).length;
  const elapsedYearDays = Math.floor(
    (Date.UTC(currentYear, currentMonth - 1, currentDay) - Date.UTC(currentYear, 0, 1)) /
      (1000 * 60 * 60 * 24)
  ) + 1;
  const thisYearWeeklyAverage = (thisYearTrainingDays * 7) / elapsedYearDays;
  const formatWeeklyAverage = (average) => average.toFixed(1);
  const todayDate = new Date(`${today}T12:00:00`);
  const mondayOffset = (todayDate.getDay() + 6) % 7;
  const weekDays = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(todayDate);
    date.setDate(todayDate.getDate() - mondayOffset + index);
    const dateKey = date.toLocaleDateString("en-CA");
    return {
      date: dateKey,
      label: date.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 2),
      day: date.getDate(),
      trained: trainingDates.has(dateKey),
      isToday: dateKey === today,
    };
  });

  if (loading) {
    return (
      <div className={styles.loading} role="status">
        <span>Loading Life…</span>
      </div>
    );
  }

  const loadErrorPanel = loadError && <div className={styles.errorPanel} role="alert">
    <span>{loadError}</span>
    <button type="button" className={styles.cancelBtn} disabled={Boolean(pendingAction)} onClick={() => { if (!hasLoaded) setLoading(true); fetchData(); }}>Retry</button>
  </div>;

  if (!hasLoaded) return <main className={styles.container}>
    <AppHeader title="Life" />
    {loadErrorPanel}
    <BottomNav active="lifestyle" />
  </main>;

  return (
    <main className={styles.container}>
      <AppHeader title="Life"><p className={styles.logo} lang="ar">أُلفة</p></AppHeader>

      {loadErrorPanel}
      {(pendingAction || notice) && <p className={styles.notice} role="status">{pendingAction ? "Updating…" : notice}</p>}
      <div className={styles.tabs} role="group" aria-label="Life area">
        <button
          type="button" aria-pressed={activeTab === "prayers"} disabled={Boolean(pendingAction)}
          className={`${styles.tab} ${activeTab === "prayers" ? styles.activeTab : ""}`}
          onClick={() => setActiveTab("prayers")}
        >
          Prayers
        </button>
        <button
          type="button" aria-pressed={activeTab === "gym"} disabled={Boolean(pendingAction)}
          className={`${styles.tab} ${activeTab === "gym" ? styles.activeTab : ""}`}
          onClick={() => setActiveTab("gym")}
        >
          Exercise
        </button>
      </div>

      {activeTab === "prayers" && (
        <section className={styles.prayerSection}>
          <div className={styles.remindersSection}>
            <div className={styles.remindersHeader}>
              <h3 className={styles.remindersTitle}>Reminders</h3>
              <button
                type="button" ref={reminderAddRef} disabled={Boolean(pendingAction)}
                className={styles.addBtn}
                onClick={() => {
                  setActionError(null);
                  if (showReminderForm && !editingReminderId) {
                    resetReminderForm();
                  } else {
                    setEditingReminderId(null);
                    setReminderForm({ title: "", intervalValue: "1", intervalUnit: "days" });
                    setShowReminderForm(true);
                  }
                }}
              >
                {showReminderForm && !editingReminderId ? "Cancel" : "+ Add"}
              </button>
            </div>

            {actionError?.scope === "reminder" && <p id="reminder-form-error" className={styles.formError} role="alert">{actionError.message}</p>}
            {showReminderForm && (
              <form className={styles.reminderForm} noValidate aria-label={editingReminderId ? "Edit reminder" : "Add reminder"} aria-busy={pendingAction === "reminder:save"} onSubmit={(event) => { event.preventDefault(); handleSaveReminder(); }}>
                <fieldset className={styles.formFields} disabled={Boolean(pendingAction)}>
                <label className={styles.formField}>
                  <span>Reminder title</span>
                <input
                  type="text"
                  ref={reminderTitleRef} required
                  aria-invalid={actionError?.field === "title"} aria-describedby={actionError?.scope === "reminder" ? "reminder-form-error" : undefined}
                  value={reminderForm.title}
                  onChange={(e) => setReminderForm({ ...reminderForm, title: e.target.value })}
                  placeholder="Reminder title"
                  className={styles.formInput}
                />
                </label>
                <div className={styles.intervalRow}>
                  <label className={styles.formField}>
                    <span>Repeat every</span>
                  <input
                    type="number"
                    min="1"
                    ref={reminderIntervalRef} step="1" required aria-label="Reminder interval"
                    aria-invalid={actionError?.field === "interval"} aria-describedby={actionError?.scope === "reminder" ? "reminder-form-error" : undefined}
                    value={reminderForm.intervalValue}
                    onChange={(e) =>
                      setReminderForm({ ...reminderForm, intervalValue: e.target.value })
                    }
                    className={styles.formInput}
                  />
                  </label>
                  <label className={styles.formField}>
                    <span>Unit</span>
                  <select
                    aria-label="Reminder interval unit"
                    value={reminderForm.intervalUnit}
                    onChange={(e) => setReminderForm({ ...reminderForm, intervalUnit: e.target.value })}
                    className={styles.formInput}
                  >
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                  </select>
                  </label>
                </div>
                <div className={styles.formActions}>
                  <button type="submit" aria-label="Save reminder" className={styles.saveBtn}>
                    {pendingAction === "reminder:save" ? "Saving…" : "Save"}
                  </button>
                  <button type="button" aria-label="Cancel reminder" onClick={resetReminderForm} className={styles.cancelBtn}>
                    Cancel
                  </button>
                </div>
                </fieldset>
              </form>
            )}

            <div className={styles.remindersList}>
              {reminders.map((reminder) => (
                <div
                  key={reminder.id}
                  className={`${styles.reminderItem} ${
                    reminderIsDue(reminder) ? styles.reminderItemDue : ""
                  }`}
                >
                  <div className={styles.reminderTopRow}>
                    <span className={`${styles.reminderRing} ${!reminder.is_active ? styles.reminderRingPaused : ""}`} aria-hidden="true">
                      <svg className={styles.ringSvg} viewBox="0 0 40 40">
                        <circle className={styles.ringTrack} cx="20" cy="20" r="17" />
                        <circle className={styles.ringValue} cx="20" cy="20" r="17" pathLength="100" strokeDasharray={`${Math.round(reminderProgress(reminder) * 100)} 100`} />
                      </svg>
                      <AppIcon name={!reminder.is_active ? "pause" : reminderIsDue(reminder) ? "bell" : "clock"} size={16} />
                    </span>
                    <div className={styles.reminderTextGroup}>
                      <span className={styles.reminderTitleText}>{reminder.title}</span>
                      <span className={styles.reminderSubText}>{formatReminderTime(reminder)}</span>
                    </div>
                    <span className={styles.reminderIntervalLabel}>
                      {formatReminderInterval(reminder.interval_hours)}
                    </span>
                  </div>

                  <div className={styles.reminderActionRow}>
                    <button
                      type="button" disabled={Boolean(pendingAction)}
                      className={styles.reminderActionBtn}
                      onClick={() => handleReminderAction(reminder.id, "done")}
                    >
                      Done
                    </button>
                    <button type="button" disabled={Boolean(pendingAction)} className={styles.reminderActionBtn} onClick={() => startEditReminder(reminder)}>
                      Edit
                    </button>
                    <button
                      type="button" disabled={Boolean(pendingAction)}
                      className={styles.reminderActionBtn}
                      onClick={() =>
                        handleReminderAction(reminder.id, reminder.is_active ? "pause" : "resume")
                      }
                    >
                      {reminder.is_active ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button" disabled={Boolean(pendingAction)}
                      className={`${styles.reminderActionBtn} ${styles.reminderDeleteBtn}`}
                      onClick={() => handleReminderAction(reminder.id, "delete")}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}

              {reminders.length === 0 && (
                <div className={styles.emptyState}>No reminders yet.</div>
              )}
            </div>
          </div>
          <details className={styles.countersSection}>
            <summary className={styles.countersSummary}>Prayer and fasting counters</summary>
          {actionError?.scope === "prayer" && <p className={styles.formError} role="alert">{actionError.message}</p>}
          <div className={styles.missedHeader}>
            <span className={styles.missedLabel}>Missed prayers</span>
            <span className={styles.missedNote}>10 years +</span>
          </div>

          <div className={styles.prayerGrid}>
            {PRAYERS.map((prayer) => (
              <div key={prayer.id} className={styles.prayerCard}>
                <div className={styles.prayerInfo}>
                  <span lang="ar" dir="rtl" className={styles.prayerNameAr}>{prayer.name}</span>
                  <span className={styles.prayerNameEn}>{prayer.nameEn}</span>
                </div>
                <div className={styles.prayerControls}>
                  <button
                    className={styles.prayerBtn}
                    aria-label={`Decrease ${prayer.nameEn}`}
                    onClick={() => handlePrayerChange(prayer.id, -1)}
                    disabled={prayers[prayer.id] === 0 || Boolean(pendingAction)}
                  >
                    −
                  </button>
                  <span className={styles.prayerCount}>{prayers[prayer.id]}</span>
                  <button aria-label={`Increase ${prayer.nameEn}`} disabled={Boolean(pendingAction)} className={styles.prayerBtn} onClick={() => handlePrayerChange(prayer.id, 1)}>
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className={styles.fastingSection}>
            <div className={styles.fastingHeader}>
              <span className={styles.fastingLabel}>Missed fasting</span>
              <span className={styles.fastingNote}>60 days +</span>
            </div>
            <div className={styles.fastingCard}>
              <div className={styles.fastingInfo}>
                <AppIcon name="life" />
                <span className={styles.fastingName}>صيام</span>
              </div>
              <div className={styles.prayerControls}>
                <button
                  className={styles.prayerBtn}
                  aria-label="Decrease fasting"
                  onClick={() => handlePrayerChange("fasting", -1)}
                  disabled={prayers.fasting === 0 || Boolean(pendingAction)}
                >
                  −
                </button>
                <span className={styles.prayerCount}>{prayers.fasting}</span>
                <button aria-label="Increase fasting" disabled={Boolean(pendingAction)} className={styles.prayerBtn} onClick={() => handlePrayerChange("fasting", 1)}>
                  +
                </button>
              </div>
            </div>
          </div>

          </details>
        </section>
      )}

      {activeTab === "gym" && (
        <section className={styles.gymSection}>
          <div className={styles.sessionsSummary}>
            <div className={styles.trainingOverview}>
              <div className={styles.trainingStat}>
                <span className={styles.sessionsNumber}>{formatWeeklyAverage(lastFourWeeksWeeklyAverage)}</span>
                <span className={styles.sessionsLabel}>Days/week · last 4 weeks</span>
              </div>
              <div className={styles.trainingDivider} />
              <div className={styles.trainingStat}>
                <span className={styles.sessionsNumber}>{formatWeeklyAverage(thisYearWeeklyAverage)}</span>
                <span className={styles.sessionsLabel}>Days/week this year</span>
              </div>
            </div>
            <div className={styles.weekStrip} aria-label="Training days this week">
              {weekDays.map((day) => (
                <div
                  key={day.date}
                  className={`${styles.weekDay} ${day.trained ? styles.trainedDay : ""} ${day.isToday ? styles.today : ""}`}
                  title={`${day.date}${day.trained ? " · trained" : ""}`}
                >
                  <span>{day.label}</span>
                  <strong>{day.day}</strong>
                  <i aria-hidden="true">{day.trained ? "✓" : ""}</i>
                </div>
              ))}
            </div>
            <button
              className={styles.quickWorkoutBtn}
              onClick={handleQuickWorkout}
              disabled={trainedToday || Boolean(pendingAction)}
            >
              {pendingAction === "gym:today" ? "Saving…" : trainedToday ? "✓ Training logged today" : "+ Log today’s training"}
            </button>
            {actionError?.scope === "gym" && !showAddSession && <p className={styles.formError} role="alert">{actionError.message}</p>}
          </div>

          <div className={styles.gymCard}>
            <div className={styles.gymCardHeader}>
              <h3>Training days</h3>
              <button
                type="button" ref={sessionAddRef} disabled={Boolean(pendingAction)}
                className={styles.addBtn}
                onClick={() => {
                  setActionError(null);
                  if (showAddSession) {
                    closeSessionForm();
                    return;
                  }
                  setShowAddSession(true);
                  setSessionForm({
                    date: getTodayBeirut(),
                    notes: "",
                  });
                }}
              >
                {showAddSession ? "Cancel" : "+ Add day"}
              </button>
            </div>

            {showAddSession && (
              <form className={styles.addForm} noValidate aria-label="Add training day" aria-busy={pendingAction === "gym:add"} onSubmit={(event) => { event.preventDefault(); handleAddSession(); }}>
                <fieldset className={styles.formFields} disabled={Boolean(pendingAction)}>
                {actionError?.scope === "gym" && <p id="training-form-error" className={styles.formError} role="alert">{actionError.message}</p>}
                <label className={styles.formField}>
                  <span>Training date</span>
                <input
                  type="date"
                  ref={sessionDateRef} required
                  aria-invalid={actionError?.field === "date"} aria-describedby={actionError?.scope === "gym" ? "training-form-error" : undefined}
                  value={sessionForm.date}
                  onChange={(e) => setSessionForm({ ...sessionForm, date: e.target.value })}
                  className={styles.formInput}
                />
                </label>
                <label className={styles.formField}>
                  <span>Notes (optional)</span>
                <input
                  type="text"
                  value={sessionForm.notes}
                  onChange={(e) => setSessionForm({ ...sessionForm, notes: e.target.value })}
                  placeholder="Notes (optional)"
                  className={styles.formInput}
                />
                </label>
                <div className={styles.formActions}>
                  <button type="submit" aria-label="Save training day" className={styles.saveBtn}>
                    {pendingAction === "gym:add" ? "Saving…" : "Save"}
                  </button>
                  <button type="button" aria-label="Cancel training day" onClick={closeSessionForm} className={styles.cancelBtn}>
                    Cancel
                  </button>
                </div>
                </fieldset>
              </form>
            )}

            <div className={styles.sessionsList}>
              {gymSessions.map((session) => (
                <div key={session.id} className={styles.sessionItem}>
                  <span className={styles.sessionDate}>{formatDate(session.date)}</span>
                  {session.notes && <span className={styles.sessionNotes}>{session.notes}</span>}
                  <button aria-label={`Delete training on ${session.date}`} disabled={Boolean(pendingAction)} className={styles.deleteBtn} onClick={() => handleDeleteSession(session.id)}>
                    <AppIcon name="trash" size={18} />
                  </button>
                </div>
              ))}
              {gymSessions.length === 0 && (
                <div className={styles.emptyState}>No training days yet.</div>
              )}
            </div>
          </div>
        </section>
      )}

      <BottomNav active="lifestyle" />
    </main>
  );
}
