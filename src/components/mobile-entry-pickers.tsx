"use client";
import * as React from "react";
import { Check, Search } from "lucide-react";
import type { Project } from "@/types";

const projectOrder = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const searchClass = "h-11 w-full rounded-xl border bg-background pl-10 pr-3 text-base";
function Find({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <div className="relative"><Search aria-hidden className="absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" /><input type="search" aria-label={label} placeholder={label} value={value} onChange={e => onChange(e.target.value)} className={searchClass} /></div>;
}
export function MobileProjectChoices({ projects, value, onChange }: { projects: Project[]; value: string; onChange: (name: string) => void }) {
  const [query, setQuery] = React.useState("");
  const names = ["No Project", ...[...new Set([value, ...projects.map(p => p.name)])].filter(name => name && name !== "No Project").sort(projectOrder.compare)];
  const visible = names.filter(name => name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="space-y-2"><Find label="Find projects" value={query} onChange={setQuery} /><div role="group" aria-label="Projects">
    {visible.map(name => <button key={name} type="button" aria-pressed={value === name} onClick={() => onChange(name)} className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm ${value === name ? "bg-accent font-semibold" : "hover:bg-accent/50"}`}><span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{backgroundColor: projects.find(p => p.name === name)?.color || "#6b7280"}} /><span className="min-w-0 flex-1 break-words">{name}</span>{value === name && <Check aria-hidden className="h-4 w-4 shrink-0" />}</button>)}
    {!visible.length && <p className="p-3 text-sm text-muted-foreground">No projects found.</p>}
  </div></div>;
}
export function MobileTagChoices({ names, value, onChange }: { names: string[]; value: string[]; onChange: (names: string[]) => void }) {
  const [query, setQuery] = React.useState("");
  const visible = [...new Set([...value, ...names])].filter(name => name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="space-y-2"><Find label="Find tags" value={query} onChange={setQuery} /><p role="status" className="text-xs text-muted-foreground">{value.length} selected</p><div>{visible.map(name => <label key={name} className="flex min-h-12 items-center gap-3 rounded-lg px-3 text-sm hover:bg-accent/50"><input type="checkbox" name="tags" checked={value.includes(name)} onChange={e => onChange(e.target.checked ? [...value, name] : value.filter(n => n !== name))} className="h-5 w-5 shrink-0 accent-primary" /><span className="break-words">{name}</span></label>)}{!visible.length && <p className="p-3 text-sm text-muted-foreground">No tags found.</p>}</div></div>;
}
