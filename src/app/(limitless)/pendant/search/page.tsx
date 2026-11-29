import { ArchiveBrowser } from "@/components/archive-browser";
import Link from "next/link";

export default async function ArchiveSearchPage({ searchParams }: {
  searchParams: Promise<{ q?: string; from?: string; to?: string }>;
}) {
  const query = await searchParams;
  return <>
    <nav className="mx-auto max-w-6xl px-5 pt-6">
      <Link href="/pendant" className="text-sm text-muted-foreground hover:text-foreground">← Back to history</Link>
    </nav>
    <ArchiveBrowser initialQuery={query.q} initialFrom={query.from} initialTo={query.to} />
  </>;
}
