"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from "@/components/ui/table";
import { humanDuration } from "@/lib/human-duration";
import { isEncryptedDescription } from "@/lib/ai-summary";
import { addCalendarDays, formatDateInTimeZone, formatTimeInTimeZone } from "@/lib/timezone";

type Row = {
  start: string;
  stop: string | null;
  seconds: number | null;
  description: string;
  project: string | null;
  color: string | null;
  tags: string[];
};
export type Report = {
  from: string;
  to: string;
  zone: string;
  expires: string;
  rows: Row[];
};

function description(row: Row) {
  return isEncryptedDescription(row.description) ? "Encrypted description" : row.description;
}

function Project({ row }: { row: Row }) {
  return <span className="inline-flex items-center gap-2 font-medium">
    <span className="size-2 shrink-0 rounded-full bg-muted-foreground" style={{ backgroundColor: row.color ?? undefined }} />
    {row.project || "No project"}
  </span>;
}

export function Tracker({ report, navigate }: {
  report: Report;
  navigate: (range: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(Date.now);
  const { from, to, zone, rows } = report;
  const live = rows.some(row => !row.stop);
  useEffect(() => {
    if (!live) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [live]);

  function range(start: string, end: string) {
    if (start && end) navigate("?" + new URLSearchParams({ from: start, to: end }));
  }
  const days = 1 + (Date.parse(to) - Date.parse(from)) / 86400000;
  const move = (n: number) => range(addCalendarDays(from, n), addCalendarDays(to, n));
  const day = (value: string) => formatDateInTimeZone(value, zone);
  const time = (value: string) => formatTimeInTimeZone(value, zone);
  const elapsed = (row: Row) => row.stop ? row.seconds ?? 0 : Math.max(0, Math.floor((now - Date.parse(row.start)) / 1000));
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(row => !query ||
    [description(row), row.project, ...row.tags].join(" ").toLowerCase().includes(query));
  const total = filtered.reduce((sum, row) => {
    const start = day(row.start);
    return sum + (start >= from && start <= to ? elapsed(row) : 0);
  }, 0);
  return <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-6 md:px-8">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-semibold">DeepLog <span className="ml-2 rounded-md bg-muted px-2 py-1 text-xs font-medium">Read only</span></h1>
      <p className="text-xs text-muted-foreground">Access expires {new Date(report.expires).toLocaleString()} local time</p>
    </header>
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="icon" aria-label="Previous period" onClick={() => move(-days)}><ChevronLeft /></Button>
      <Input className="w-auto" aria-label="From" type="date" value={from} onChange={e => {
        const date = e.target.value;
        if (date) range(date, date > to || addCalendarDays(date, 30) < to ? addCalendarDays(date, days - 1) : to);
      }} />
      <span className="text-sm text-muted-foreground">to</span>
      <Input className="w-auto" aria-label="Through" type="date" value={to} onChange={e => {
        const date = e.target.value;
        if (date) range(date < from || addCalendarDays(date, -30) > from ? addCalendarDays(date, 1 - days) : from, date);
      }} />
      <Button variant="outline" size="icon" aria-label="Next period" onClick={() => move(days)}><ChevronRight /></Button>
      <Button variant="ghost" onClick={() => navigate("")}>Last 7 days</Button>
      <Input type="search" className="md:ml-auto md:w-72" aria-label="Search entries" placeholder="Search descriptions, projects, tags" value={search} onChange={e => setSearch(e.target.value)} />
    </div>
    <div className="flex justify-between gap-2 text-sm">
      <span className="text-muted-foreground">{zone} · Up to 31 days at a time</span>
      <strong className="tabular-nums">Total {humanDuration(total)}</strong>
    </div>
    <div className="overflow-hidden rounded-xl border">
      <Table className="w-full">
        <TableHeader className="hidden bg-muted/30 md:table-header-group">
          <TableRow>{["Date","Description","Project","Tags","Time","Duration"].map(title =>
            <TableHead key={title} className="px-4 py-3 font-medium text-muted-foreground">{title}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody>
          {!filtered.length && <TableRow><TableCell colSpan={6} className="h-24 text-center">No matching entries in this period.</TableCell></TableRow>}
          {filtered.map((row, index) => {
            const times = <>{time(row.start)} to {row.stop ? time(row.stop) : <strong className="text-emerald-600">Live</strong>}</>;
            const tags = row.tags.map(tag => <span className="mr-1 inline-block rounded-md bg-muted px-2 py-1 text-xs" key={tag}>{tag}</span>);
            return <TableRow key={index} className={!row.stop ? "bg-emerald-500/5" : ""}>
              <TableCell className="hidden px-4 md:table-cell">{day(row.start)}</TableCell>
              <TableCell className="w-full min-w-0 whitespace-pre-wrap break-words px-4 py-3 [overflow-wrap:anywhere]">
                <div className="mb-1 flex justify-between gap-3 md:hidden"><Project row={row} /><strong>{humanDuration(elapsed(row))}</strong></div>
                {description(row) || <span className="text-muted-foreground">No description</span>}
                <div className="mt-1 text-xs text-muted-foreground md:hidden">{day(row.start)} · {times} {tags}</div>
              </TableCell>
              <TableCell className="hidden px-4 md:table-cell"><Project row={row} /></TableCell>
              <TableCell className="hidden max-w-48 whitespace-normal px-4 md:table-cell">{tags}</TableCell>
              <TableCell className="hidden px-4 tabular-nums md:table-cell">{times}</TableCell>
              <TableCell className="hidden px-4 font-medium tabular-nums md:table-cell">{humanDuration(elapsed(row))}</TableCell>
            </TableRow>;
          })}
        </TableBody>
      </Table>
    </div>
  </main>;
}
