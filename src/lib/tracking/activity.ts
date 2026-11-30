import type { TrackingStore } from "./runtime";

/** The small current-activity projection shared by DeepLog and its host summaries. */
export async function currentTrackingActivity(store: TrackingStore) {
  const [entry] = await store.entries((query) =>
    query.is("stop_time", null).order("start_time", { ascending: false }).limit(1),
  );
  if (!entry) return null;
  const [project] = entry.project_id
    ? await store.rows("tracking_projects", (query) =>
        query
          .eq("source_id", entry.project_id)
          .eq("workspace_source_id", entry.workspace_id)
          .limit(1),
      )
    : [];
  return {
    description: entry.description.slice(0, 4000),
    start: entry.start,
    project: project
      ? {
          name: project.name.slice(0, 1000),
          color: /^#[0-9a-f]{6}$/i.test(project.color ?? "") ? project.color! : "#6b7280",
        }
      : null,
  };
}
