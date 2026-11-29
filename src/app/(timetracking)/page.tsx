"use client";

import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { TimeTrackerTable } from "@/components/time-tracker-table";
import { apiFetch } from "@/lib/api-fetch";
import { TrackingSyncStatus } from "@/components/tracking-sync-status";
import { AppSettings } from "@/components/app-settings";
import { WelcomeForm } from "@/components/welcome-form";
import { EncryptionProvider } from "@/contexts/encryption-context";
import { DescriptionDraftsProvider } from "@/contexts/description-drafts-context";
import Image from "next/image";
import * as React from "react";
import { useSearchParams } from "next/navigation";

function HomeContent() {
  const searchParams = useSearchParams();
  const [ownerSignIn, setOwnerSignIn] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [hasCredentials, setHasCredentials] = React.useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);

  // Check credentials after mount to avoid hydration mismatch
  React.useEffect(() => {
    setMounted(true);
    const sessionToken = localStorage.getItem("toggl_session_token");
    setHasCredentials(!!sessionToken);
    if(!sessionToken){
      let disposed=false;
      void apiFetch("/api/tracking/status").then(async response=>{
        const status=await response.json();
        if(response.status===401&&status.code==="DEEPLOG_SIGN_IN_REQUIRED"&&!disposed)setOwnerSignIn(true);
        if(response.ok&&status.storage_enabled&&!disposed){
          if(!localStorage.getItem("toggl_session_token"))localStorage.setItem("toggl_session_token","deeplog-storage");
          setHasCredentials(true);
        }
      }).catch(()=>{});
      return()=>{disposed=true;};
    }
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
    localStorage.removeItem("toggl_session_token");
    localStorage.removeItem("toggl_api_key"); // Also remove old API key if it exists
    setHasCredentials(false);
  };

  // Don't render until mounted to avoid hydration mismatch
  if (!mounted) {
    return null;
  }

  if(ownerSignIn)return <main className="min-h-screen grid place-items-center p-8"><div className="space-y-4 text-center"><h1 className="text-xl font-semibold">Your DeepLog history</h1><p>Sign in to access your saved time entries.</p><a className="underline" href="/login">Sign in to DeepLog</a></div></main>;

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
                <a
                  href="https://track.toggl.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline transition-colors duration-200"
                >
                  Toggl Track
                </a>{" "}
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
        className={`min-h-screen bg-background transition-all duration-500 ${
          isTransitioning ? "opacity-0 scale-95" : "opacity-100 scale-100"
        }`}
      >
        <div className="container mx-auto px-3 pt-3 pb-0 md:py-8 md:px-4 max-w-7xl">
        {!isFullscreen && (
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3 md:mb-4">
            <div className="flex items-center space-x-2 mx-auto">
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
              <TrackingSyncStatus />
              <AppSettings showTogglKey={true} showLimitlessKey={true} onResetCredentials={handleCredentialsReset} />
            </div>
          </div>
        )}

        <DescriptionDraftsProvider><TimeTrackerTable key={searchParams.get("context") ?? "timeline"} onFullscreenChange={handleFullscreenChange} /></DescriptionDraftsProvider>
      </div>
    </main>
    </EncryptionProvider>
  );
}

export default function Home() {
  return <React.Suspense fallback={null}><HomeContent /></React.Suspense>;
}
