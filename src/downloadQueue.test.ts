import { expect, it } from "vitest";
import { DownloadQueue, recoverQueue } from "./downloadQueue";
import type { QueueItem, QueueStatus, Track } from "./types";

function row(id: number, status: QueueStatus = "waiting"): QueueItem {
  return { id: String(id), track: { id } as Track, status, progress: 45, message: "", addedAt: "" };
}

it("shares one FIFO and one concurrency limit across batches and retries", async () => {
  const pool = new DownloadQueue();
  pool.setLimit(2);
  const started: number[] = [];
  const finish = new Map<number, () => void>();
  const run = (item: QueueItem) => new Promise<void>(resolve => {
    started.push(item.track.id);
    finish.set(item.track.id, resolve);
  });
  pool.enqueue([row(1), row(2), row(3)], run);
  await Promise.resolve();
  const next = pool.enqueue([row(1), row(3), row(4), row(4)], run);
  await Promise.resolve();
  expect(next.map(item => item.track.id)).toEqual([4]);
  expect(started).toEqual([1, 2]);
  pool.setLimit(1);
  finish.get(1)!();
  await Promise.resolve();
  expect(started).toEqual([1, 2]);
  finish.get(2)!();
  await Promise.resolve();
  expect(started).toEqual([1, 2, 3]);
  pool.setLimit(2);
  expect(started).toEqual([1, 2, 3, 4]);
  finish.get(3)!();
  finish.get(4)!();
  await Promise.resolve();
  expect(pool.enqueue([row(1)], run)).toHaveLength(1);
  await Promise.resolve();
  expect(started).toEqual([1, 2, 3, 4, 1]);
  finish.get(1)!();
});

it("makes interrupted work retryable while leaving completed rows alone", () => {
  const terminal = [row(4, "saved"), row(5, "skipped"), row(6, "failed")];
  const result = recoverQueue([row(1), row(2, "checking"), row(3, "downloading"), ...terminal]);
  for (const item of result.slice(0,3)) {
    expect(item.status).toBe("failed");
    expect(item.progress).toBe(0);
    expect(item.message).toMatch(/interrupted/i);
  }
  expect(result.slice(3)).toEqual(terminal);
  expect(recoverQueue(result)).toEqual(result);
});
