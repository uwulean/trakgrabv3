import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { envelope, MiniPlayer, timeLabel } from "./MiniPlayer";
import type { Track } from "./types";

it("preserves negative peaks and the last sample when regrouping waveform bars", () => {
  const source = new Float32Array([0, -1, .5, 0, .25, 0, -.75]);
  expect([...envelope(source, 2)]).toEqual([1, .75]);
  expect([...envelope(source, 1)]).toEqual([1]);
});

it("seeks the media element in seconds and shows elapsed and total time", () => {
  const audio = document.createElement("audio");
  Object.defineProperty(audio, "duration", { value: 173 });
  const track = { title: "Example", artist: "Producer" } as Track;
  render(<MiniPlayer track={track} audioRef={{ current: audio }} playing={false} loading={false} onToggle={vi.fn()}/>);
  const slider = screen.getByRole("slider", { name: "Seek track" });
  fireEvent.change(slider, { target: { value: "68.3" } });
  expect(audio.currentTime).toEqual(68.3);
  expect(slider.getAttribute("aria-valuetext")).toBe("1:08 of 2:53");
  expect(timeLabel(NaN)).toBe("0:00");
});
