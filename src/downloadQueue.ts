import type { QueueItem } from "./types";

// A saved row cannot still have a worker after the desktop process exits.
// Let the user decide whether to retry, especially with Replace enabled.
export function recoverQueue(items: QueueItem[]): QueueItem[] {
  return items.map(item => ["waiting", "checking", "downloading"].includes(item.status)
    ? { ...item, status: "failed", progress: 0, message: "Interrupted when the app closed. Retry to restart." }
    : item);
}

interface Job {
  item: QueueItem;
  run: (item: QueueItem) => Promise<void>;
}

// One FIFO across all submissions, including retries. Each job's callback
// captures the directory and file settings from when it was added.
export class DownloadQueue {
  private readonly ids = new Set<number>();
  private readonly waiting: Job[] = [];
  private running = 0;
  private limit = 1;

  setLimit(value: number) {
    this.limit = Number.isFinite(value) ? Math.max(1, Math.min(4, Math.floor(value))) : 1;
    this.pump();
  }

  enqueue(items: QueueItem[], run: Job["run"]): QueueItem[] {
    const accepted = items.filter(item => {
      if (this.ids.has(item.track.id)) return false;
      this.ids.add(item.track.id);
      this.waiting.push({ item, run });
      return true;
    });
    // Return the accepted rows to React before the first status update.
    queueMicrotask(() => this.pump());
    return accepted;
  }

  private pump() {
    while (this.running < this.limit && this.waiting.length) {
      const { item, run } = this.waiting.shift()!;
      this.running++;
      void run(item).finally(() => {
        this.ids.delete(item.track.id);
        this.running--;
        this.pump();
      });
    }
  }
}
