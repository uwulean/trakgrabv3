import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const controls = vi.hoisted(() => ({
  startDragging: vi.fn(), toggleMaximize: vi.fn(), minimize: vi.fn(), close: vi.fn()
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => controls }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

it("opens the matching producer and renders the catalogue on immediate Enter", async () => {
  const artist = { name: "Artist", slug: "artist", url: "https://traktrain.com/artist", score: 96 };
  vi.mocked(invoke).mockImplementation(async <T,>(command: string): Promise<T> => {
    if (command === "default_download_path") return "/tmp" as T;
    if (command === "search_artists") return [artist] as T;
    if (command === "fetch_profile") return {
      ...artist, pagesScanned: 2,
      tracks: [{ id: 1, artist: artist.name, title: "First track", tags: ["ambient"] }]
    } as T;
    throw new Error(command);
  });
  render(<App />);
  const input = screen.getByPlaceholderText(/Producer name/);
  fireEvent.change(input, { target: { value: "art" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByText("First track")).toBeTruthy();
  expect(screen.getByText(/2 pages/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("search_artists", { query: "art" });
  expect(invoke).toHaveBeenCalledWith("fetch_profile", { input: artist.url });
});

it("drags the header even on its center text and leaves window controls alone", () => {
  vi.mocked(invoke).mockResolvedValue("/tmp");
  render(<App />);
  const header = screen.getByRole("banner");
  expect(header.textContent).not.toContain("3.0");
  fireEvent.mouseDown(header.querySelector(".titlebar-context")!, { button: 0, detail: 1 });
  fireEvent.mouseDown(header, { button: 0, detail: 2 });
  fireEvent.mouseDown(header, { button: 2 });
  const minimize = screen.getByLabelText("Minimize");
  fireEvent.mouseDown(minimize, { button: 0 });
  fireEvent.click(minimize);
  expect(controls.startDragging).toHaveBeenCalledTimes(1);
  expect(controls.toggleMaximize).toHaveBeenCalledTimes(1);
  expect(controls.minimize).toHaveBeenCalledTimes(1);
});
