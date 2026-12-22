"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import styles from "./login.module.css";

export default function Login() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false);
  const router = useRouter();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || !password) return;
    submittingRef.current = true;
    setLoading(true);
    setError("");

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (response.ok) {
        router.push("/dashboard");
        router.refresh();
      } else {
        setError(response.status === 429 ? "Too many attempts. Try again in one minute." : response.status === 401 ? "Incorrect password. Try again." : "Could not sign in. Try again.");
      }
    } catch (err) {
      setError("Could not connect. Check your connection and try again.");
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  return (
    <main className={styles.container}>
      <div className={styles.card}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.mark} src="/icons/icon-192x192.png" alt="" width={64} height={64} />
        <h1 className={styles.logo}>BelowYourMeans</h1>

        <form onSubmit={handleSubmit} className={styles.form} aria-busy={loading}>
          <label htmlFor="login-password" className={styles.label}>Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            disabled={loading}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "login-error" : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={styles.input}
            autoFocus
          />

          {error && <p id="login-error" className={styles.error} role="alert">{error}</p>}

          <button
            type="submit"
            className={styles.button}
            disabled={loading || !password}
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
