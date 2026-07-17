import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, ArtistSuggestion, DownloadOutcome, Profile, Track } from "./types";

export const searchArtists = (query: string) => invoke<ArtistSuggestion[]>("search_artists", { query });

export const fetchProfile = (input: string) => invoke<Profile>("fetch_profile", { input });

export const getDefaultDownloadPath = () => invoke<string>("default_download_path");

export const loadPreviewAudio = (track: Track) => invoke<string>("load_preview_audio", { track });

export const downloadTrack = (track: Track, settings: AppSettings) => invoke<DownloadOutcome>("download_track", {
  request: {
    track,
    downloadDir: settings.downloadDir,
    filenameTemplate: settings.filenameTemplate,
    duplicatePolicy: settings.duplicatePolicy,
    subfolderByArtist: settings.subfolderByArtist,
    embedMetadata: settings.embedMetadata,
    embedCover: settings.embedCover
  }
});
