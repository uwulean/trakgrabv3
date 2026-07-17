import { describe, expect, it } from "vitest";
import { activeQueueCount, formatBytes } from "./utils";
import type { QueueItem } from "./types";

describe("display utilities", () => {
  it("formats transfer sizes", () => {
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(2_621_440)).toBe("2.5 MB");
  });

  it("counts work that still needs attention", () => {
    const items = ["waiting", "downloading", "saved", "failed"].map((status, index) => ({ id: String(index), status })) as QueueItem[];
    expect(activeQueueCount(items)).toBe(2);
  });
});
