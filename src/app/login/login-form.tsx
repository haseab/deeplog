"use client";

import { loginDestination } from "@/lib/auth/destination";
import { FormEvent, useState } from "react";
import { useSearchParams } from "next/navigation";

export function LoginForm() {
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setState("sending");
    try {
      const response = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, destination: searchParams.get("app") === "pendant" ? "pendant" : "tracking", next: loginDestination(searchParams.get("next"), searchParams.get("app") === "pendant" ? "/pendant" : "/") }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not request a sign-in link.");
      setState("sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in is temporarily unavailable.");
      setState("idle");
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-2">
          <p className="text-sm font-medium text-muted-foreground">deeplog</p>
          <h1 className="text-2xl font-semibold tracking-tight">Sign in to DeepLog</h1>
          <p className="text-sm text-muted-foreground">Use your approved email address.</p>
        </div>
        {state === "sent" ? (
          <div className="space-y-4" role="status">
            <p className="text-sm">If this address is approved, a sign-in link is on its way. Open it in this browser.</p>
            <button className="text-sm underline underline-offset-4" onClick={() => setState("idle")}>Use another address</button>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <label className="block space-y-2 text-sm font-medium">
              <span>Email</span>
              <input
                autoFocus type="email" autoComplete="email" required maxLength={320}
                value={email} onChange={event => setEmail(event.target.value)}
                disabled={state === "sending"}
                className="h-11 w-full rounded-md border bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="you@example.com"
              />
            </label>
            <button type="submit" disabled={state === "sending"} className="h-11 w-full rounded-md bg-primary text-sm font-medium text-primary-foreground disabled:opacity-60">
              {state === "sending" ? "Sending…" : "Email me a sign-in link"}
            </button>
          </form>
        )}
        {(error || searchParams.get("error") === "link") && (
          <p role="alert" className="text-sm text-destructive">
            {error || "This link could not be used. Request a new link and open it in this browser."}
          </p>
        )}
      </div>
    </main>
  );
}
