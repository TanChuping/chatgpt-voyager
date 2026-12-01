import { afterEach, expect, it, vi } from "vitest";
import { queueTimelineHierarchyEdit } from "../timelineHierarchyEdit";
const key = "gptTimelineHierarchy";

afterEach(() => vi.unstubAllGlobals());

it("serializes independent turn edits and preserves opaque records and metadata", async () => {
  const opaque = { unknown: [1, 2] };
  let saved: any = { revisionTag: "keep", conversations: { odd: opaque } };
  const set = vi.fn(async (value) => {
    saved = structuredClone(value[key]);
  });
  const get = vi.fn(async () => ({ [key]: structuredClone(saved) }));
  vi.stubGlobal("chrome", { storage: { local: { get, set } } });
  const edit = (id: string, turnId: string) =>
    queueTimelineHierarchyEdit("https://chatgpt.com/c/" + id, {
      conversationId: "gpt:conv:" + id,
      kind: "level",
      turnId,
      value: 3,
    });
  await Promise.all([edit("a", "1"), edit("b", "2"), edit("a", "3")]);
  expect(saved).toMatchObject({
    revisionTag: "keep",
    conversations: {
      odd: opaque,
      "gpt:conv:a": { levels: { "1": 3, "3": 3 } },
      "gpt:conv:b": { levels: { "2": 3 } },
    },
  });
  saved = { conversations: null };
  await expect(edit("a", "4")).rejects.toThrow();
  expect(set).toHaveBeenCalledTimes(3);
  expect(saved).toEqual({ conversations: null });
});
