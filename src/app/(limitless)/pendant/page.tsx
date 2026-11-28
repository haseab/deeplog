import { ArchiveBrowser } from "@/components/archive-browser";
export default async function PendantPage({ searchParams }: { searchParams: Promise<{ q?: string; from?: string; to?: string }> }) {
  const query = await searchParams;
  return <ArchiveBrowser initialQuery={query.q} initialFrom={query.from} initialTo={query.to} />;
}
