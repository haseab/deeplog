import type { DescriptionSection } from "@/lib/description-sections";
import type { RecentTimerEntry } from "@/lib/recent-timers-cache";
import type { Project, Tag } from "@/types";

export function MobileTimerLabel({ suggestion, section, projects, tags }: {
  suggestion: RecentTimerEntry;
  section?: DescriptionSection;
  projects: Project[];
  tags: Tag[];
}) {
  const project = projects.find(p => p.id === suggestion.projectId);
  const showProject = section === "activity" || (section === "context" && project);
  const names = section === "activity"
    ? tags.filter(tag => suggestion.tagIds.includes(tag.id))
    : [];
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm">{suggestion.description}</span>
      {showProject && (
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: project?.color || "#6b7280" }} />
            <span className="truncate">{project?.name || "No Project"}</span>
          </span>
          {names.map(tag => (
            <span key={tag.id} className="rounded bg-muted px-1.5 [overflow-wrap:anywhere]">{tag.name}</span>
          ))}
        </span>
      )}
    </span>
  );
}
