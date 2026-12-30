import { beforeEach, expect, it, vi } from "vitest";
import { getMany, setMany } from "idb-keyval";
import { openDownloads, saveDownloads } from "./downloadStorage";
import type { QueueItem } from "./types";

vi.mock("idb-keyval", () => ({ getMany: vi.fn(), setMany: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

it("keeps both legacy lists until a successful migration", async () => {
  localStorage.setItem("trakgrab.queue.v4", '[{"id":"q"}]');
  localStorage.setItem("trakgrab.history.v3.3", '[{"id":"h"}]');
  vi.mocked(getMany).mockResolvedValue([undefined, undefined]);
  vi.mocked(setMany).mockRejectedValueOnce(new Error("Quota"));
  await expect(openDownloads()).rejects.toThrow("Quota");
  expect(localStorage.length).toBe(2);
  expect(await openDownloads()).toEqual({ queue: [{ id: "q" }], history: [{ id: "h" }] });
  expect(localStorage.length).toBe(0);
});

it("skips progress writes and persists completion and history together", () => {
  const queue = [{ id: "a", status: "checking" } as QueueItem];
  const previous = { queue, history: [] };
  saveDownloads(previous, { ...previous, queue: [{ ...queue[0], status: "downloading", progress: 91 }] });
  expect(setMany).not.toHaveBeenCalled();
  const saved: QueueItem[] = [{ ...queue[0], status: "saved" }];
  saveDownloads(previous, { queue: saved, history: [] });
  expect(setMany).toHaveBeenCalledWith([["trakgrab.history.v3.3", []], ["trakgrab.queue.v4", saved]]);
});
