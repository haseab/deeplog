import { expect, it, vi } from "vitest";
import { commitEntryDeletion } from "./entry-deletion";
import { EntryMutations } from "./entry-mutations";

it("does not claim completion until the delete is acknowledged", async () => {
  let acknowledge!: (response: Response) => void;
  const remove = vi.fn(), restore = vi.fn(), confirmed = vi.fn();
  const request = vi.fn(() => new Promise<Response>(resolve => { acknowledge = resolve; }));
  const pending = commitEntryDeletion({remove, restore, confirmed, request});
  expect(remove).toHaveBeenCalledOnce(); expect(confirmed).not.toHaveBeenCalled();
  acknowledge(new Response(null, {status:204})); await pending;
  expect(confirmed).toHaveBeenCalledOnce(); expect(restore).not.toHaveBeenCalled();
});
it.each([503,401,429])("restores failed deletion %i and permits an explicit retry", async status => {
  let visible = true;
  const confirmed = vi.fn();
  const request = vi.fn().mockResolvedValueOnce(new Response(null,{status})).mockResolvedValueOnce(new Response(null,{status:204}));
  const options = {remove:()=>{visible=false;},restore:()=>{visible=true;},confirmed,request};
  await expect(commitEntryDeletion(options)).rejects.toThrow("restored");
  expect(visible).toBe(true); expect(confirmed).not.toHaveBeenCalled(); expect(request).toHaveBeenCalledTimes(1);
  await commitEntryDeletion(options);
  expect(visible).toBe(false); expect(confirmed).toHaveBeenCalledOnce();
});
it("an Undo cancels a deferred delete without touching the server", async () => {
  const queue = new EntryMutations(), request = vi.fn();
  const operation = queue.reserve([41], () => commitEntryDeletion({remove:vi.fn(),restore:vi.fn(),confirmed:vi.fn(),request}));
  expect(operation.cancel()).toBe(true);
  await queue.run([41],async()=>{});
  expect(request).not.toHaveBeenCalled();
});
it("restores after a network failure and never automatically replays a write", async () => {
  const request = vi.fn().mockRejectedValue(new Error("offline")), restore = vi.fn(), confirmed=vi.fn();
  await expect(commitEntryDeletion({request,restore,confirmed,remove:vi.fn()})).rejects.toThrow("offline");
  expect(restore).toHaveBeenCalledOnce(); expect(request).toHaveBeenCalledOnce(); expect(confirmed).not.toHaveBeenCalled();
});
