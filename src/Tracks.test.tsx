import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { fetchProfile } from "./api";
import { feedTracks, FollowingPage, ProfileView, type TrackActions } from "./Tracks";
import type { Profile, Track } from "./types";

vi.mock("./api", () => ({ fetchProfile: vi.fn() }));

function track(id: number, createdAt?: string): Track {
  return {
    id, title: "Track " + id, artist: "Test", artistSlug: "test", userId: 1,
    bpm: null, tags: [], imageUrl: "", previewUrl: "test", trackUrl: "", price: "",
    verifiedProfile: true, createdAt
  };
}

function profile(slug: string, tracks: Track[]): Profile {
  return { name: slug, slug, url: "https://traktrain.com/" + slug, avatarUrl: "", tracks, pagesScanned: 1, adsRejected: 0 };
}

function actions(): TrackActions {
  return { onDownload: vi.fn(), downloadedIds: new Set([1]), onPlay: vi.fn(), playingId: null, loadingAudioId: null };
}

it("keeps the selection across filters and downloads the rest of the whole catalogue", () => {
  const callbacks = actions();
  const tracks = [track(1), track(2), track(3)];
  render(<ProfileView profile={profile("test", tracks)} actions={callbacks} followed={false} onFollow={vi.fn()}/>);
  fireEvent.click(screen.getByLabelText("Select Track 2"));
  fireEvent.change(screen.getByPlaceholderText("Filter tracks"), { target: { value: "Track 3" } });
  fireEvent.click(screen.getByText("Download selected (1)"));
  expect(callbacks.onDownload).toHaveBeenCalledWith([tracks[1]]);
  expect(screen.queryByText(/Download selected/)).toBeNull();
  fireEvent.click(screen.getByText("Download the rest (2)"));
  expect(callbacks.onDownload).toHaveBeenLastCalledWith(tracks.slice(1));
});

it("merges verified tracks from multiple producers, newest first, without repeats", () => {
  const a = profile("a", [track(1), track(4, "2026-02-01"), { ...track(8), verifiedProfile: false }]);
  const b = profile("b", [track(2, "2026-04-01"), track(4, "2026-02-01")]);
  expect(feedTracks([a, b], new Set([1])).map(row => row.id)).toEqual([2, 4]);
});

it("identifies an incomplete feed and refreshes to show all producers", async () => {
  const callbacks = actions();
  const a = profile("a", [track(1), track(2)]);
  const b = profile("b", [track(3)]);
  vi.mocked(fetchProfile).mockResolvedValueOnce(a).mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  render(<FollowingPage producers={[a, b]} actions={callbacks} onOpen={vi.fn()} onUnfollow={vi.fn()}/>);
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load b");
  fireEvent.click(await screen.findByText("Download available (1)"));
  expect(callbacks.onDownload).toHaveBeenCalledWith([track(2)]);
  fireEvent.click(screen.getByText("Refresh"));
  await screen.findByText("2 tracks not yet downloaded");
  fireEvent.click(screen.getByText("Download all (2)"));
  expect(callbacks.onDownload).toHaveBeenLastCalledWith([track(3), track(2)]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows the caught-up state after the last track is downloaded", async () => {
  const a = profile("a", [track(1)]);
  vi.mocked(fetchProfile).mockResolvedValueOnce(a);
  render(<FollowingPage producers={[a]} actions={actions()} onOpen={vi.fn()} onUnfollow={vi.fn()}/>);
  expect(await screen.findByText("You're up to date")).toBeTruthy();
  expect(screen.queryByLabelText("Download track")).toBeNull();
});
