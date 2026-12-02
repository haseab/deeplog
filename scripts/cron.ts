type CronEnvironment = {
  RETRACE_BEARER_TOKEN?: string;
  DEEPLOG_CRON_SECRET?: string;
  DEEPLOG_EXTRACTION_URL?: string;
};

async function requireSuccessfulResponse(
  response: Response,
  operation: string
): Promise<string> {
  const resultText = await response.text();
  if (!response.ok) {
    throw new Error(`${operation} failed (${response.status}): ${resultText}`);
  }
  return resultText;
}

async function runTaskExtraction(env: CronEnvironment): Promise<boolean> {
  try {
    if (!env.DEEPLOG_CRON_SECRET) throw new Error("DEEPLOG_CRON_SECRET is not set");
    const url = env.DEEPLOG_EXTRACTION_URL || "https://deeplog.app/api/cron/extract-tasks";
    if (new URL(url).protocol !== "https:") throw new Error("Extraction requires an HTTPS endpoint");
    const response = await fetch(url, {
      method: "POST", signal: AbortSignal.timeout(290_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.DEEPLOG_CRON_SECRET}` },
      body: JSON.stringify({}),
    });
    const report = await response.json().catch(() => null);
    // Never log the response body: it contains private candidate task text.
    console.log("Task extraction status:", {
      httpStatus: response.status, source: report?.source,
      counts: report?.counts, deliveredTasks: report?.deliveredTasks,
    });
    return response.ok && report?.success === true;
  } catch {
    console.error("Task extraction request failed");
    return false;
  }
}

const cron = {
  async scheduled(
    event: ScheduledEvent,
    env: CronEnvironment
  ) {
    const currentHour = new Date().getUTCHours();
    // Keep hourly integrations at their original cadence. Extraction has its
    // own trigger so continuous transcripts do not outgrow the processing rate.
    if (event.cron === "*/5 * * * *") {
      const taskExtraction = await runTaskExtraction(env);
      return { success: taskExtraction, hour: currentHour, tasksRun: { taskExtraction } };
    }

    try {
      const response = await fetch(
        "http://prod-dashboard-server-production.up.railway.app/api/cron/todoist",
        { method: "POST" }
      );
      await requireSuccessfulResponse(response, "Todoist cron");
      console.log("Triggered todoist endpoint");
    } catch (error) {
      console.error("Error triggering todoist endpoint:", error);
    }

    let feedbackSync = false;
    try {
      if (!env.RETRACE_BEARER_TOKEN) {
        console.warn("Skipping feedback sync: RETRACE_BEARER_TOKEN is not set");
      } else {
        const response = await fetch("https://retrace.to/api/feedback/sync", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.RETRACE_BEARER_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        const resultText = await requireSuccessfulResponse(
          response,
          "Feedback sync"
        );
        feedbackSync = true;
        console.log("Triggered retrace feedback sync:", resultText);
      }
    } catch (error) {
      console.error("Error triggering retrace feedback sync:", error);
    }

    const taskExtraction = false;

    return {
      success: true,
      hour: currentHour,
      tasksRun: {
        todoist: true,
        feedbackSync,
        taskExtraction,
      },
    };
  },
};

export default cron;
