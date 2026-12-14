"use client";

import { NATIVE_TRACKING_TOKEN, DEEPLOG_SIGN_IN_REQUIRED_EVENT, activateNativeTracking, activateTogglTracking, browserTrackingBackend, resetTrackingConnection, selectBrowserTrackingBackend } from "@/lib/tracking-backend";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { TimeTrackerTable } from "@/components/time-tracker-table";
import { apiFetch } from "@/lib/api-fetch";
import { AppSettings } from "@/components/app-settings";
import { WelcomeForm } from "@/components/welcome-form";
import { EncryptionProvider } from "@/contexts/encryption-context";
import { DescriptionDraftsProvider } from "@/contexts/description-drafts-context";
import Image from "next/image";
import * as React from "react";
import { useSearchParams } from "next/navigation";

function HomeContent() {
  const searchParams = useSearchParams();
  const [signInRequired, setSignInRequired] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState("");
  const [mounted, setMounted] = React.useState(false);
  const [hasCredentials, setHasCredentials] = React.useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [isMobile, setIsMobile] = React.useState(false);
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // An authenticated owner uses native storage; everyone else keeps the public Toggl flow.
  React.useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const initialToken = localStorage.getItem("toggl_session_token");
    const savedSession = !!initialToken;
    const requireSignIn = () => {
      if (browserTrackingBackend() !== "deeplog") return;
      setSignInRequired(true);
      controller.abort();
    };
    window.addEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, requireSignIn);
    const stale = () => disposed || controller.signal.aborted || initialToken !== localStorage.getItem("toggl_session_token");
    setHasCredentials(savedSession);
    setMounted(true);
    void (async () => {
      try {
        const response = await apiFetch("/api/tracking/status", {
          headers: {
            "x-deeplog-backend": "auto",
            ...(initialToken === NATIVE_TRACKING_TOKEN ? { "x-toggl-session-token": initialToken } : {}),
          },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (stale()) return;
        if (response.status === 401 && (await response.clone().json().catch(() => null))?.code === "DEEPLOG_SIGN_IN_REQUIRED" && !stale()) {
          requireSignIn();
          return;
        }
        if (!response.ok) throw Error("Could not check the tracking connection.");
        const status = await response.json();
        if (stale()) return;
        if (status.storage_enabled) {
          activateNativeTracking();
          setHasCredentials(true);
        } else setHasCredentials(!!activateTogglTracking());
      } catch {
        if (stale()) return;
        if (browserTrackingBackend() === "deeplog" && !savedSession) setConnectionError("Your DeepLog connection is temporarily unavailable. Try again.");
        else if (!savedSession) setHasCredentials(!!activateTogglTracking());
      } finally { if (!disposed) setMounted(true); }
    })();
    return () => {
      disposed = true;
      window.removeEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, requireSignIn);
      controller.abort();
    };
  }, []);

  const handleFullscreenChange = React.useCallback((fullscreen: boolean) => {
    setIsFullscreen(fullscreen);
  }, []);

  const handleCredentialsSubmit = async (sessionToken: string) => {
    setIsTransitioning(true);

    // Store the session token in localStorage
    try {
      const token = await deepLogFrontendHost().saveTogglSession?.(sessionToken) ?? sessionToken;
      localStorage.setItem("toggl_session_token", token);
      selectBrowserTrackingBackend("toggl");
    } catch (error) {
      setIsTransitioning(false);
      throw error;
    }

    // Add a smooth transition delay
    await new Promise((resolve) => setTimeout(resolve, 500));

    setHasCredentials(true);
    setIsTransitioning(false);
  };

  const handleCredentialsReset = () => {
    resetTrackingConnection();
    localStorage.removeItem("toggl_api_key"); // Also remove old API key if it exists
    setHasCredentials(false);
  };

  // Don't render until mounted to avoid hydration mismatch
  if (!mounted) {
    return null;
  }

  if (signInRequired) return (
    <main className="min-h-dvh grid place-items-center p-8">
      <div className="space-y-4 text-center">
        <p role="alert">Your DeepLog session has ended. Sign in to access your saved history.</p>
        <a className="inline-block rounded-xl border px-5 py-3" href="/login">Sign in to DeepLog</a>
      </div>
    </main>
  );

  if (connectionError) return <main className="min-h-screen grid place-items-center p-8"><div className="space-y-4 text-center"><p role="alert">{connectionError}</p><button className="rounded-xl border px-5 py-3" onClick={() => window.location.reload()}>Try again</button></div></main>;

  // Show welcome form if no credentials
  if (!hasCredentials) {
    return (
      <WelcomeForm
        onCredentialsSubmit={handleCredentialsSubmit}
        helpText={
          <div className="space-y-3">
            <div>
              <strong>How to get your session token:</strong>
            </div>
            <ol className="list-decimal list-inside space-y-1 text-sm">
              <li>
                Log into{" "}
                Toggl Track{" "}
                in your browser
              </li>
              <li>Open Developer Tools (F12 or right-click → Inspect)</li>
              <li>Go to Application/Storage → Cookies</li>
              <li>
                Find the cookie named{" "}
                <code className="bg-muted px-1 py-0.5 rounded text-xs">
                  __Secure-accounts-session
                </code>
              </li>
              <li>Copy the value - this is your session token</li>
            </ol>
            <p className="text-xs text-muted-foreground">
              Note: Session tokens expire every month and need to be refreshed
            </p>
          </div>
        }
      />
    );
  }

  // Show main app with transition
  return (
    <EncryptionProvider>
      <main
        className={`flex min-h-0 ${deepLogFrontendHost().viewport === "container" ? "h-full overflow-hidden md:overflow-visible" : "h-dvh"} flex-col bg-background md:block md:h-auto md:min-h-screen transition-all duration-500 ${
          isTransitioning ? "opacity-0 scale-95" : "opacity-100 scale-100"
        }`}
      >
        <div className="container mx-auto flex min-h-0 flex-1 flex-col px-3 pt-2 pb-0 md:block md:py-8 md:px-4 max-w-7xl">
        {!isFullscreen && (
          <div className="hidden md:flex flex-wrap justify-between items-center gap-2 mb-4">
            <div className={deepLogFrontendHost().hideAppTitle ? "hidden md:flex items-center space-x-2 mx-auto" : "flex items-center space-x-2 mx-auto"}>
              <Image
                src="/deeplog.svg"
                alt="deeplog Logo"
                width={28}
                height={28}
                className="dark:invert transition-transform duration-200 hover:scale-110"
              />
              <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-foreground">
                DeepLog
              </h1>
            </div>
            <div className="flex items-center space-x-2">
              {!isMobile && <AppSettings showTogglKey={true} onResetCredentials={handleCredentialsReset} />}
            </div>
          </div>
        )}

        <DescriptionDraftsProvider><TimeTrackerTable key={browserTrackingBackend() + ":" + (searchParams.get("context") ?? "timeline")} onFullscreenChange={handleFullscreenChange} mobileSettings={isMobile && <AppSettings showTogglKey={true} onResetCredentials={handleCredentialsReset} />} /></DescriptionDraftsProvider>
      </div>
    </main>
    </EncryptionProvider>
  );
}

export default function Home() {
  return <React.Suspense fallback={null}><HomeContent /></React.Suspense>;
}
