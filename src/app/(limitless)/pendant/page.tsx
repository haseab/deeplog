"use client";

import { AppSettings } from "@/components/app-settings";
import { LimitlessTranscriptionTable } from "@/components/limitless-transcription-table";
import { Button } from "@/components/ui/button";
import { EncryptionProvider } from "@/contexts/encryption-context";
import { toast } from "@/lib/toast";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

function HistoryContent() {
  const params = useSearchParams();
  const from = params.get("from") || undefined, to = params.get("to") || undefined;
  const rangeLabel = from && to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to))
    ? new Date(from).toLocaleString() + " to " + new Date(to).toLocaleString() : "today";
  const query = params.get("q") || rangeLabel;
  async function signOut() {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      window.location.assign("/login");
    } catch { toast.error("Sign-out could not be confirmed. Please try again."); }
  }
  return <main className="min-h-screen bg-background">
    <div className="container mx-auto py-8 px-4 max-w-7xl">
      <header className="flex flex-wrap justify-between items-center gap-4 mb-8">
        <div className="flex items-center space-x-2">
          <Image src="/deeplog.svg" alt="deeplog Logo" width={28} height={28} className="dark:invert" />
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">History</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" asChild><Link href="/pendant/search">Search archive</Link></Button>
          <AppSettings showTogglKey />
          <Button variant="ghost" size="sm" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </header>
      <LimitlessTranscriptionTable initialQuery={query} initialFrom={from} initialTo={to} source="archive" />
    </div>
  </main>;
}

export default function PendantPage() {
  return <EncryptionProvider>
    <Suspense fallback={<main className="min-h-screen bg-background flex items-center justify-center"><p role="status" className="text-muted-foreground">Loading history…</p></main>}>
      <HistoryContent />
    </Suspense>
  </EncryptionProvider>;
}
