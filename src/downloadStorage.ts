import { getMany, setMany } from "idb-keyval";
import type { HistoryItem, QueueItem } from "./types";

const QUEUE = "trakgrab.queue.v4";
const HISTORY = "trakgrab.history.v3.3";

export interface Downloads {
  queue: QueueItem[];
  history: HistoryItem[];
}

function legacyRows(key: string) {
  const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(rows)) throw new Error("Invalid download data");
  return rows;
}

// Commit both lists together before reclaiming the old Web Storage space.
export async function openDownloads(): Promise<Downloads> {
  const [queue, history] = await getMany([QUEUE, HISTORY]);
  const data = { queue: queue ?? legacyRows(QUEUE), history: history ?? legacyRows(HISTORY) };
  if (!Array.isArray(data.queue) || !Array.isArray(data.history)) throw new Error("Invalid download data");
  if (!queue || !history) await setMany([[QUEUE, data.queue], [HISTORY, data.history]]);
  localStorage.removeItem(QUEUE);
  localStorage.removeItem(HISTORY);
  return data;
}

function unfinished(item: QueueItem) {
  return ["waiting", "checking", "downloading"].includes(item.status);
}

// Progress events can arrive many times a second. Unfinished jobs all recover
// as interrupted, so only persist additions, removals and final results.
export function saveDownloads(previous: Downloads, next: Downloads) {
  const changes: [string, QueueItem[] | HistoryItem[]][] = [];
  if (previous.history !== next.history) changes.push([HISTORY, next.history]);
  if (previous.queue.length !== next.queue.length || next.queue.some((item, index) => {
    const before = previous.queue[index];
    return item !== before && (item.id !== before.id || !unfinished(item) || !unfinished(before));
  })) changes.push([QUEUE, next.queue]);
  return changes.length ? setMany(changes) : undefined;
}
