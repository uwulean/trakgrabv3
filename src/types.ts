export type PageName = "discover" | "following" | "queue" | "library" | "settings";

export interface ArtistSuggestion {
  name: string;
  slug: string;
  url: string;
  score: number;
}

export interface Track {
  id: number;
  title: string;
  artist: string;
  artistSlug: string;
  userId: number;
  bpm: number | null;
  tags: string[];
  imageUrl: string;
  previewUrl: string;
  trackUrl: string;
  price: string;
  verifiedProfile: boolean;
  createdAt?: string | null;
}

export type Producer = Pick<Profile, "name" | "slug" | "url" | "avatarUrl">;

export interface Profile {
  name: string;
  slug: string;
  url: string;
  avatarUrl: string;
  tracks: Track[];
  adsRejected: number;
  pagesScanned: number;
}

export type QueueStatus = "waiting" | "checking" | "downloading" | "saved" | "skipped" | "failed";

export interface QueueItem {
  id: string;
  track: Track;
  status: QueueStatus;
  progress: number;
  message: string;
  path?: string;
  addedAt: string;
}

export interface HistoryItem {
  id: string;
  trackId: number;
  title: string;
  artist: string;
  imageUrl: string;
  path: string;
  savedAt: string;
}

export interface AppSettings {
  theme: "ink" | "paper" | "black";
  accent: string;
  compact: boolean;
  motion: boolean;
  downloadDir: string;
  filenameTemplate: string;
  duplicatePolicy: "skip" | "rename" | "overwrite";
  subfolderByArtist: boolean;
  embedMetadata: boolean;
  embedCover: boolean;
  concurrency: number;
}

export interface DownloadOutcome {
  status: "saved" | "not_available" | "skipped";
  path: string | null;
  message: string;
}

export interface DownloadProgress {
  trackId: number;
  received: number;
  total: number | null;
  percent: number;
}
