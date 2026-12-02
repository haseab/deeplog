import { describe,it,expect } from "vitest";
import { replayRecentTimerOperations, validRecentTimer, timerKey } from "./recent-timer-sync";
import type { RecentTimerEntry } from "./recent-timers-cache";
const timer: RecentTimerEntry = {id:1,description:"Planning",projectId:2,tagIds:[4,3],usageCount:7};
describe("recent timer sync",() => {
 it("matches equivalent tag ordering",() => expect(timerKey(timer)).toBe(timerKey({...timer,tagIds:[3,4]})));
 it("preserves concurrent server and unsent local increments",() => {
  expect(replayRecentTimerOperations([{...timer,usageCount:9}],[{id:"op",kind:"increment",timer:{...timer,usageCount:8}}])[0].usageCount).toBe(10);
 });
 it("replays ranking resets and deletions over a slow snapshot",() => {
  expect(replayRecentTimerOperations([timer],[{id:"a",kind:"reset",timer}])[0].usageCount).toBe(0);
  expect(replayRecentTimerOperations([timer],[{id:"a",kind:"delete",timer}])).toEqual([]);
 });
 it("merges browser imports without summing duplicate legacy usage",() => {
  expect(replayRecentTimerOperations([timer],[{id:"a",kind:"seed",timer}])[0].usageCount).toBe(7);
 });
 it("rejects invalid and unbounded payloads",() => {
  expect(validRecentTimer({...timer,usageCount:-1})).toBe(false);
  expect(validRecentTimer({...timer,tagIds:["3"]})).toBe(false);
  expect(validRecentTimer({...timer,description:"x".repeat(2001)})).toBe(false);
  expect(validRecentTimer(timer)).toBe(true);
 });
});
