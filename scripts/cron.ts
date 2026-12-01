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

const cron = {
  async scheduled(
    _event: ScheduledEvent,
    env: CronEnvironment
  ) {
    const currentHour = new Date().getUTCHours();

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

    let taskExtraction = false;
    if (currentHour % 3 === 0) {
      console.log(`Running task extraction at hour ${currentHour}`);
      try {
        if (!env.DEEPLOG_CRON_SECRET) {
          throw new Error("DEEPLOG_CRON_SECRET is not set");
        }
        const extractionUrl = env.DEEPLOG_EXTRACTION_URL || "https://deeplog.app/api/cron/extract-tasks";
        if (new URL(extractionUrl).protocol !== "https:") {
          throw new Error("Set DEEPLOG_EXTRACTION_URL to the HTTPS extraction endpoint on the Railway service with a persistent volume");
        }
        const response = await fetch(
          extractionUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${env.DEEPLOG_CRON_SECRET}`,
            },
            body: JSON.stringify({}),
          }
        );
        const resultText = await requireSuccessfulResponse(
          response,
          "Task extraction"
        );
        taskExtraction = true;
        console.log("Task extraction result:", resultText);
      } catch (error) {
        console.error("Error running task extraction:", error);
      }
    } else {
      console.log(
        `Skipping task extraction at hour ${currentHour} (not a multiple of 3)`
      );
    }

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
