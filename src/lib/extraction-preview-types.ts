/** Browser-safe response contract. Server extraction implementations stay private. */
export type PreviewReport = {
  runId: string;
  dryRun: true;
  todoistEnabled: false;
  startDate: string;
  endDate: string;
  discoveryComplete: boolean;
  discoveryError?: string;
  complete: boolean;
  totalTranscripts: number;
  extractedTranscripts: number;
  failedTranscripts: number;
  unavailableTranscripts: number;
  transcripts: PreviewReport["recordings"];
  totalRecordings: number;
  extractedRecordings: number;
  failedRecordings: number;
  unavailableRecordings: number;
  taskCount: number;
  recordings: Array<{
    id: string; startTime: string; endTime?: string;
    chunks: number; chunksDone: number; state: string; errors: string[]; tasks: string[];
  }>;
};
