import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchArtists } from "./api";
import { useProducerSearch } from "./useProducerSearch";

vi.mock("./api", () => ({ searchArtists: vi.fn() }));
const artist = { name: "Artist", slug: "artist", url: "https://traktrain.com/artist", score: 95 };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

function setup(query: string) {
  const open = vi.fn();
  const { result } = renderHook(() => useProducerSearch(open));
  act(() => result.current.setQuery(query));
  return { open, result };
}

it("waits for a partial match even if Enter beats the debounce", async () => {
  vi.mocked(searchArtists).mockResolvedValue([artist]);
  const { result, open } = setup("art");
  await act(() => result.current.submitSearch());
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(searchArtists).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(artist.url);
});

it("shares a pending request and ignores it after the query changes", async () => {
  let finish!: (items: typeof artist[]) => void;
  vi.mocked(searchArtists).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const { result, open } = setup("art");
  act(() => vi.advanceTimersByTime(400));
  const submitted = result.current.submitSearch();
  act(() => result.current.setQuery("other"));
  await act(async () => { finish([artist]); await submitted; });
  expect(searchArtists).toHaveBeenCalledTimes(1);
  expect(result.current.suggestions).toEqual([]);
  expect(open).not.toHaveBeenCalled();
});

it("shows lookup failures and still allows an exact username", async () => {
  vi.mocked(searchArtists).mockRejectedValue("Search unavailable");
  const { result, open } = setup("artist");
  await act(() => result.current.submitSearch());
  expect(result.current.searchError).toBe("Search unavailable");
  expect(open).toHaveBeenCalledWith("artist", "Search unavailable");
});

it.each([artist.url, "traktrain.com/t/42"])("opens %s without a name lookup", async input => {
  const { result, open } = setup(input);
  await act(async () => { await vi.advanceTimersByTimeAsync(400); await result.current.submitSearch(); });
  expect(searchArtists).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledWith(input);
});
