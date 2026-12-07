// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
const record = vi.hoisted(() => vi.fn());
vi.mock("./sync-diagnostics", () => ({recordSyncDiagnostic: record}));
import { traceSaveStage } from "./save-trace";
afterEach(()=>{vi.useRealTimers();vi.clearAllMocks();});
it("logs bounded waits without retrying or settling the operation",()=>{
 vi.useFakeTimers();const finish=traceSaveStage("write.network",{entryId:42});
 vi.advanceTimersByTime(120000);
 expect(record.mock.calls.map(([r])=>r.fields.outcome)).toEqual(["begin","still-waiting","still-waiting"]);
 finish("response",201);finish("failed");
 expect(record).toHaveBeenCalledTimes(4);expect(vi.getTimerCount()).toBe(0);
 expect(record.mock.calls[3][0]).toMatchObject({entryId:42,fields:{outcome:"response",status:201}});
});
it("clears timers and tolerates a failed log sink",()=>{
 vi.useFakeTimers();record.mockImplementation(()=>{throw Error("sink unavailable");});
 let finish!:ReturnType<typeof traceSaveStage>;
 expect(()=>{finish=traceSaveStage("write.prepare");}).not.toThrow();
 expect(()=>finish("failed")).not.toThrow();expect(vi.getTimerCount()).toBe(0);
});
