import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { downloadTrack, fetchProfile, getDefaultDownloadPath, loadPreviewAudio } from "./api";
import {
  CheckIcon, ChevronIcon, CloseIcon, CompassIcon, DownloadIcon, FolderIcon,
  LibraryIcon, LinkIcon, LogoMark, HeartIcon, QueueIcon, RetryIcon, SearchIcon,
  SettingsIcon, TrashIcon
} from "./icons";
import type {
  AppSettings, ArtistSuggestion, DownloadProgress, HistoryItem, PageName, Producer, Profile, QueueItem, Track
} from "./types";
import { Appearance, accentHex, accentInk } from "./Appearance";
import { Avatar, FollowingPage, ProfileView, type TrackActions } from "./Tracks";
import { MiniPlayer } from "./MiniPlayer";
import { DownloadQueue, recoverQueue } from "./downloadQueue";
import { needsSearch, useProducerSearch } from "./useProducerSearch";
import { saveDownloads, type Downloads } from "./downloadStorage";
import { activeQueueCount, shortDate, uid } from "./utils";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "ink",
  accent: "pink",
  compact: false,
  motion: true,
  downloadDir: "",
  filenameTemplate: "{artist} — {title}",
  duplicatePolicy: "skip",
  subfolderByArtist: true,
  embedMetadata: true,
  embedCover: true,
  concurrency: 2
};

const loadStored = <T,>(key: string, fallback: T): T => {
  try {
    const value = localStorage.getItem(key);
    if (!value) return fallback;
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(fallback)) return (Array.isArray(parsed) ? parsed : fallback) as T;
    if (fallback && typeof fallback === "object" && parsed && typeof parsed === "object") {
      return { ...fallback, ...parsed } as T;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
};

const pageLabels: Record<PageName, string> = {
  discover: "Discover",
  following: "Following",
  queue: "Download queue",
  library: "Library",
  settings: "Preferences"
};

interface ToastMessage { id: string; tone: "good" | "bad" | "neutral"; text: string }

function Titlebar({ page }: { page: PageName }) {
  const appWindow = getCurrentWindow();
  return (
    <header className="titlebar" onMouseDown={event => {
      if (event.button !== 0 || (event.target as Element).closest(".window-controls")) return;
      event.preventDefault();
      if (event.detail === 2) void appWindow.toggleMaximize();
      else void appWindow.startDragging();
    }}>
      <div className="titlebar-brand"><LogoMark size={26} />TrakGrab</div>
      <div className="titlebar-context">{pageLabels[page]}</div>
      <div className="window-controls">
        <button aria-label="Minimize" onClick={() => void appWindow.minimize()}><span className="minimize-mark" /></button>
        <button aria-label="Maximize" onClick={() => void appWindow.toggleMaximize()}><span className="maximize-mark" /></button>
        <button className="window-close" aria-label="Close" onClick={() => void appWindow.close()}><CloseIcon size={15} /></button>
      </div>
    </header>
  );
}

function Sidebar({ page, onNavigate, queueCount }: { page: PageName; onNavigate: (page: PageName) => void; queueCount: number }) {
  const nav = [
    { key: "discover" as const, label: "Discover", icon: CompassIcon },
    { key: "following" as const, label: "Following", icon: HeartIcon },
    { key: "queue" as const, label: "Queue", icon: QueueIcon },
    { key: "library" as const, label: "Library", icon: LibraryIcon }
  ];
  return (
    <aside className="sidebar">
      <div className="nav-caption">Workspace</div>
      <nav>
        {nav.map(({ key, label, icon: NavIcon }) => (
          <button key={key} aria-current={page === key ? "page" : undefined} className={`nav-item ${page === key ? "active" : ""}`} onClick={() => onNavigate(key)}>
            <NavIcon size={19} /><span>{label}</span>
            {key === "queue" && queueCount > 0 && <span className="nav-badge">{queueCount}</span>}
          </button>
        ))}
      </nav>
      <div className="sidebar-spacer" />
      <button className={`nav-item ${page === "settings" ? "active" : ""}`} onClick={() => onNavigate("settings")}>
        <SettingsIcon size={19} /><span>Preferences</span>
      </button>
    </aside>
  );
}

function SearchBox({
  query, setQuery, suggestions, searching, searchError, onChoose, onSubmit, inputRef
}: {
  query: string; setQuery: (value: string) => void; suggestions: ArtistSuggestion[]; searching: boolean; searchError: string;
  onChoose: (item: ArtistSuggestion) => void; onSubmit: () => void; inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className={`search-shell ${focused ? "focused" : ""}`}>
      <SearchIcon size={21} />
      <input
        ref={inputRef}
        value={query}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmit();
          if (event.key === "Escape") { setQuery(""); inputRef.current?.blur(); }
        }}
        aria-label="Search Traktrain" placeholder="Producer name or Traktrain link"
        autoComplete="off"
        spellCheck={false}
      />
      {searching ? <span className="search-spinner" /> : query ? (
        <button className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}><CloseIcon size={14} /></button>
      ) : <kbd>Ctrl K</kbd>}
      <button className="submit-search" aria-label="Search" onClick={() => query.trim() ? onSubmit() : inputRef.current?.focus()}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
      </button>
      {focused && needsSearch(query.trim()) && (
        <div className="suggestions-panel">
          <div className="suggestions-heading"><span>Producers</span><small>Traktrain search</small></div>
          {suggestions.length > 0 ? suggestions.map((item, index) => (
            <button key={`${item.slug}-${index}`} onMouseDown={(event) => event.preventDefault()} onClick={() => onChoose(item)}>
              <span className="suggestion-avatar">{item.name.slice(0, 1).toUpperCase()}</span>
              <span className="suggestion-copy"><strong>{item.name}</strong><small>traktrain.com/{item.slug}</small></span>
              <span className="match-label">{item.score >= 92 ? "Close match" : "Result"}</span>
              <ChevronIcon size={16} />
            </button>
          )) : !searching && (
            <div className="empty-suggestions">
              <LinkIcon size={18} /><span>{searchError || "No producer suggestions."} Paste a profile URL or press Enter to try an exact username.</span>
            </div>
          )}
          <button className="search-enter-row" onMouseDown={(event) => event.preventDefault()} onClick={onSubmit}>
            <span>Open “{query.trim()}”</span><kbd>Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
}

function DiscoverArt() {
  return <div className="brand-stage">
    <div className="brand-orbits" aria-hidden="true"><i/><i/><i/><i/></div>
    <div className="brand-spectrum" aria-hidden="true">
      {Array.from({ length: 93 }, (_, i) => (
        <i key={i} style={{height: `${14 + 76 * Math.abs(Math.sin(i * .31) * Math.cos(i * 1.78))}%`, animationDelay: `-${i * .17}s`}}/>
      ))}
    </div>
    <LogoMark size={68}/>
    <h1>TrakGrab</h1>
  </div>;
}

function RecentProducers({ recent, onOpen, onClear }: {
  recent: Producer[]; onOpen: (url: string) => void; onClear: () => void;
}) {
  if (!recent.length) return null;
  return <div className="discover-links">
    <div className="recent-heading"><h2>Recent producers</h2><button onClick={onClear}>Clear recent</button></div>
    <div className="recent-producers">
      {recent.map(artist => <button className="producer-link" key={artist.slug} onClick={() => onOpen(artist.url)}>
        <Avatar producer={artist}/><strong>{artist.name}</strong><small>@{artist.slug}</small>
      </button>)}
    </div>
  </div>;
}

function LoadingProfile() {
  return (
    <div className="profile-loading" aria-label="Loading profile">
      <div className="loading-line short"/><div className="loading-line title"/><div className="loading-line medium"/>
      <div className="loading-toolbar"/>
      {[0, 1, 2, 3].map((item) => <div className="loading-track" key={item}><i/><span/><b/></div>)}
    </div>
  );
}

function QueuePage({ items, onRetry, onClear }: { items: QueueItem[]; onRetry: (tracks: Track[]) => void; onClear: () => void }) {
  const waiting = items.filter((item) => ["waiting", "checking", "downloading"].includes(item.status)).length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  return (
    <section className="page-section queue-page">
      <div className="page-heading-row">
        <div><span className="page-kicker">CONTROL ROOM</span><h1>Download queue</h1><p>Every completed file is checked before it is marked saved.</p></div>
        <div className="queue-toolbar">
          {failedCount > 1 && <button className="quiet-button" onClick={() => onRetry(items.filter(item => item.status === "failed").map(item => item.track))}><RetryIcon size={15}/> Retry all</button>}
          {items.some((item) => ["saved", "skipped", "failed"].includes(item.status)) && <button className="quiet-button" onClick={onClear}><TrashIcon size={15}/> Clear finished</button>}
        </div>
      </div>
      <div className="queue-summary">
        <article><span>In progress</span><strong>{waiting.toString().padStart(2, "0")}</strong></article>
        <article><span>Failed</span><strong>{failedCount.toString().padStart(2, "0")}</strong></article>
        <article><span>Completed</span><strong>{items.filter((item) => item.status === "saved").length.toString().padStart(2, "0")}</strong></article>
      </div>
      {items.length === 0 ? (
        <div className="large-empty"><QueueIcon size={28}/><h2>Nothing waiting</h2><p>Search an artist and choose Download all. Progress will appear here.</p></div>
      ) : (
        <div className="queue-list">
          {items.map((item) => (
            <article className="queue-row" key={item.id}>
              <div className="queue-cover">{item.track.imageUrl ? <img src={item.track.imageUrl} alt=""/> : item.track.artist.slice(0,1)}</div>
              <div className="queue-copy">
                <strong>{item.track.title}</strong><span>{item.track.artist}</span>
                {item.status === "downloading" && <div className="queue-progress"><i style={{ width: `${item.progress}%` }}/></div>}
                <small>{item.message}</small>
              </div>
              <div className={`queue-state state-${item.status}`}><i/>{item.status}</div>
              <div className="queue-actions">
                {item.status === "saved" && item.path && <button onClick={() => void revealItemInDir(item.path!)}>Show in folder <FolderIcon size={14}/></button>}
                {item.status === "failed" && <button onClick={() => onRetry([item.track])}>Retry <RetryIcon size={14}/></button>}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function LibraryPage({ history, onClear }: { history: HistoryItem[]; onClear: (ids?: Set<string>) => void }) {
  const [selected, setSelected] = useState(new Set<string>());
  const [view, setView] = useState<"tracks" | "artists">("tracks");
  const artists = useMemo(() => {
    const grouped = new Map<string, { artist: string; count: number; imageUrl: string; latestPath: string; latestAt: string }>();
    history.forEach((item) => {
      const key = item.artist.trim().toLowerCase();
      const current = grouped.get(key);
      if (!current) {
        grouped.set(key, { artist: item.artist, count: 1, imageUrl: item.imageUrl, latestPath: item.path, latestAt: item.savedAt });
      } else {
        current.count += 1;
        if (new Date(item.savedAt).getTime() > new Date(current.latestAt).getTime()) {
          current.latestAt = item.savedAt;
          current.latestPath = item.path;
          if (item.imageUrl) current.imageUrl = item.imageUrl;
        }
      }
    });
    return [...grouped.values()].sort((a, b) => b.count - a.count || a.artist.localeCompare(b.artist));
  }, [history]);
  return (
    <section className="page-section library-page">
      <div className="page-heading-row">
        <div><span className="page-kicker">LOCAL ARCHIVE</span><h1>Library</h1><p>Clearing history leaves your files on disk.</p></div>
        <div className="library-toolbar">
          <div className="segmented library-view-filter"><button className={view === "tracks" ? "active" : ""} onClick={() => setView("tracks")}>Tracks</button><button className={view === "artists" ? "active" : ""} onClick={() => { setView("artists"); setSelected(new Set()); }}>Artists</button></div>
          {history.length > 0 && !selected.size && <button className="quiet-button" onClick={() => onClear()}><TrashIcon size={15}/> Clear history</button>}
        </div>
      </div>
      {selected.size > 0 && <div className="library-selection">
        <strong>{selected.size} selected</strong>
        <button className="selection-clear" onClick={() => setSelected(new Set())}>Deselect all</button>
        <button className="quiet-button" onClick={() => { onClear(selected); setSelected(new Set()); }}><TrashIcon size={15}/> Clear selected</button>
      </div>}
      {history.length === 0 ? <div className="large-empty"><LibraryIcon size={28}/><h2>Your shelves are clear</h2><p>Completed downloads will be indexed here.</p></div> : view === "artists" ? (
        <div className="library-grid artist-library-grid">
          {artists.map((artist) => <button key={artist.artist.toLowerCase()} className="library-card artist-card" onClick={() => void revealItemInDir(artist.latestPath)}>
            <div className="library-art">{artist.imageUrl ? <img src={artist.imageUrl} alt=""/> : <span>{artist.artist.slice(0,1)}</span>}<div className="artist-count">{artist.count}</div><i><FolderIcon size={18}/></i></div>
            <strong>{artist.artist}</strong><span>{artist.count} {artist.count === 1 ? "track" : "tracks"} downloaded</span><small>Latest {shortDate(artist.latestAt)}</small>
          </button>)}
        </div>
      ) : (
        <div className="library-grid">
          {history.map(item => <div className="library-entry" key={item.id}>
            <input type="checkbox" aria-label={`Select ${item.title}`} checked={selected.has(item.id)} onChange={() => {
              const next = new Set(selected);
              if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
              setSelected(next);
            }}/>
            <button className="library-card" title="Show in folder" onClick={() => void revealItemInDir(item.path)}>
            <div className="library-art">{item.imageUrl ? <img src={item.imageUrl} alt=""/> : <span>{item.artist.slice(0,1)}</span>}<i><FolderIcon size={18}/></i></div>
            <strong>{item.title}</strong><span>{item.artist}</span><small>{shortDate(item.savedAt)}</small>
            </button>
          </div>)}
        </div>
      )}
    </section>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <button className={`toggle ${checked ? "on" : ""}`} role="switch" aria-checked={checked} onClick={() => onChange(!checked)}><i/></button>;
}

function SettingsPage({ settings, setSettings }: { settings: AppSettings; setSettings: React.Dispatch<React.SetStateAction<AppSettings>> }) {
  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => setSettings((current) => ({ ...current, [key]: value }));
  const pickFolder = async () => {
    const selected = await choosePath({ directory: true, multiple: false, defaultPath: settings.downloadDir || undefined, title: "Choose TrakGrab download folder" });
    if (typeof selected === "string") update("downloadDir", selected);
  };
  return (
    <section className="page-section settings-page">
      <div className="page-heading-row"><div><span className="page-kicker">MAKE IT YOURS</span><h1>Preferences</h1><p>Appearance, file naming and download behavior.</p></div></div>
      <div className="settings-layout">
        <Appearance settings={settings} update={update}/>

        <section className="settings-card file-card">
          <div className="settings-card-title"><div><h2>Files</h2><p>Where finished direct downloads land.</p></div></div>
          <label className="field-label">Download location</label>
          <button className="path-picker" onClick={() => void pickFolder()}><FolderIcon size={18}/><span>{settings.downloadDir || "Loading default Downloads folder…"}</span><ChevronIcon size={16}/></button>
          <label className="field-label" htmlFor="filename-template">Filename template</label>
          <input id="filename-template" className="settings-input" value={settings.filenameTemplate} onChange={(event) => update("filenameTemplate", event.target.value)} />
          <div className="token-row"><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{artist}`)}>{"{artist}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{title}`)}>{"{title}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{bpm}`)}>{"{bpm}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{id}`)}>{"{id}"}</button></div>
          <div className="setting-row compact"><div><strong>Artist subfolders</strong><small>Keep each producer in a separate folder</small></div><Toggle checked={settings.subfolderByArtist} onChange={(value) => update("subfolderByArtist", value)}/></div>
        </section>

        <section className="settings-card metadata-card">
          <div className="settings-card-title"><div><h2>File details</h2><p>Keep saved tracks neatly organized.</p></div></div>
          <div className="setting-row"><div><strong>Track information</strong><small>Title, artist, BPM and source link</small></div><Toggle checked={settings.embedMetadata} onChange={(value) => update("embedMetadata", value)}/></div>
          <div className="setting-row"><div><strong>Cover artwork</strong><small>Keep the original artwork with the saved file</small></div><Toggle checked={settings.embedCover} onChange={(value) => update("embedCover", value)}/></div>
          <div className="setting-row"><div><strong>Existing files</strong><small>What happens when a filename already exists</small></div><select value={settings.duplicatePolicy} onChange={(event) => update("duplicatePolicy", event.target.value as AppSettings["duplicatePolicy"])}><option value="skip">Skip</option><option value="rename">Keep both</option><option value="overwrite">Replace</option></select></div>
        </section>

        <section className="settings-card workflow-card">
          <div className="settings-card-title"><div><h2>Workflow</h2><p>Set the limit across the entire queue.</p></div></div>
          <div className="setting-row"><div><strong>Parallel downloads</strong><small>{settings.concurrency} simultaneous queue workers</small></div><input type="range" min="1" max="4" value={settings.concurrency} onChange={(event) => update("concurrency", Number(event.target.value))}/></div>
        </section>
      </div>
    </section>
  );
}

export default function App({ initialDownloads }: { initialDownloads?: Downloads }) {
  const [page, setPage] = useState<PageName>("discover");
  const [settings, setSettings] = useState<AppSettings>(() => loadStored("trakgrab.settings.v4", DEFAULT_SETTINGS));
  const [queue, setQueue] = useState<QueueItem[]>(() => recoverQueue(initialDownloads?.queue ?? []));
  const [workers] = useState(() => new DownloadQueue());
  useEffect(() => workers.setLimit(settings.concurrency), [workers, settings.concurrency]);
  const [history, setHistory] = useState<HistoryItem[]>(initialDownloads?.history ?? []);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [following, setFollowing] = useState<Producer[]>(() => loadStored("trakgrab.following", []));
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [audioLoadingId, setAudioLoadingId] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioLoadTokenRef = useRef(0);
  const [recent, setRecent] = useState<Producer[]>(() => loadStored("trakgrab.recent", []));
  const searchInputRef = useRef<HTMLInputElement>(null);
  const downloadedIds = useMemo(() => new Set(history.map((item) => item.trackId)), [history]);

  const toast = useCallback((text: string, tone: ToastMessage["tone"] = "neutral") => {
    const id = uid();
    setToasts((items) => [...items, { id, text, tone }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4200);
  }, []);

  const previousDownloads = useRef(initialDownloads ?? { queue, history });
  useEffect(() => {
    const next = { queue, history };
    const saving = saveDownloads(previousDownloads.current, next);
    previousDownloads.current = next;
    void saving?.catch(() => {
      toast("Couldn’t save the queue or library. Check available disk space.", "bad");
    });
  }, [queue, history, toast]);

  useEffect(() => { localStorage.setItem("trakgrab.settings.v4", JSON.stringify(settings)); }, [settings]);
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    const color = accentHex(settings.accent);
    const ink = accentInk(color);
    const root = document.documentElement;
    root.style.setProperty("--accent", color);
    root.style.setProperty("--accent-ink", ink);
    root.style.setProperty("--highlight", (settings.theme === "paper") === (ink === "#ffffff")
      ? color : `color-mix(in srgb, ${color} 60%, var(--text))`);
    root.classList.toggle("compact-tracks", settings.compact);
    document.documentElement.classList.toggle("reduce-motion", !settings.motion);
  }, [settings.theme, settings.accent, settings.motion, settings.compact]);
  useEffect(() => { localStorage.setItem("trakgrab.following", JSON.stringify(following)); }, [following]);
  useEffect(() => { localStorage.setItem("trakgrab.recent", JSON.stringify(recent)); }, [recent]);
  useEffect(() => {
    if (!settings.downloadDir) void getDefaultDownloadPath().then((path) => setSettings((value) => ({ ...value, downloadDir: path }))).catch(() => undefined);
  }, [settings.downloadDir]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setPage("discover"); window.setTimeout(() => searchInputRef.current?.focus(), 0); }
      if (event.code === "Space" && currentTrack && !(event.target instanceof Element && event.target.closest("input,textarea,select,button"))) { event.preventDefault(); void toggleAudio(currentTrack); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const subscription = listen<DownloadProgress>("download-progress", ({ payload }) => {
      setQueue((items) => items.map((item) => item.track.id === payload.trackId && ["checking", "downloading"].includes(item.status)
        ? { ...item, status: "downloading", progress: Math.max(0, Math.min(100, payload.percent)), message: payload.total ? `${Math.round(payload.percent)}% received` : "Receiving file…" }
        : item));
    });
    return () => { void subscription.then(unlisten => unlisten()); };
  }, []);

  const profileRequest = useRef(0);
  const loadProfile = useCallback(async (input: string, searchError?: string) => {
    if (!input.trim()) return;
    const current = ++profileRequest.current;
    setLoadingProfile(true);
    try {
      const result = await fetchProfile(input.trim());
      if (profileRequest.current !== current) return;
      setProfile(result);
      const { name, slug, url, avatarUrl } = result;
      setRecent(items => [{ name, slug, url, avatarUrl }, ...items.filter(item => item.slug !== slug)].slice(0, 4));
    } catch (error) {
      if (profileRequest.current !== current) return;
      toast(searchError ? `${searchError} Exact username lookup failed. ${String(error)}` : String(error), "bad");
    } finally {
      if (profileRequest.current === current) setLoadingProfile(false);
    }
  }, [toast]);

  const { query, setQuery, suggestions, searching, searchError, submitSearch } = useProducerSearch(loadProfile);

  const updateQueue = useCallback((id: string, patch: Partial<QueueItem>) => {
    setQueue((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
  }, []);

  const runDownloads = useCallback((tracks: Track[]) => {
    const candidates: QueueItem[] = tracks.filter(track => track.verifiedProfile && track.previewUrl).map(track => ({
      id: uid(), track, status: "waiting", progress: 0, message: "Waiting for a worker", addedAt: new Date().toISOString()
    }));
    if (!candidates.length) { toast("No downloadable tracks are selected", "bad"); return; }
    const pending = workers.enqueue(candidates, async (item) => {
      updateQueue(item.id, { status: "checking", message: "Validating artist and audio source…" });
      try {
        const outcome = await downloadTrack(item.track, settings);
        if (outcome.status === "saved" && outcome.path) {
          updateQueue(item.id, { status: "saved", progress: 100, path: outcome.path, message: outcome.message });
          setHistory((items) => [{ id: uid(), trackId: item.track.id, title: item.track.title, artist: item.track.artist, imageUrl: item.track.imageUrl, path: outcome.path!, savedAt: new Date().toISOString() }, ...items.filter((entry) => entry.trackId !== item.track.id)]);
        } else if (outcome.status === "skipped") {
          updateQueue(item.id, { status: "skipped", message: outcome.message });
        } else {
          updateQueue(item.id, { status: "failed", message: outcome.message });
        }
      } catch (error) {
        updateQueue(item.id, { status: "failed", message: String(error) });
      }
    });
    if (!pending.length) { toast("Those tracks are already in the queue"); return; }
    const retryIds = new Set(pending.map(item => item.track.id));
    setQueue(items => [...pending, ...items.filter(item => item.status !== "failed" || !retryIds.has(item.track.id))]);
    setPage("queue");
  }, [workers, settings, toast, updateQueue]);

  const home = !profile && !loadingProfile;
  const showDiscover = () => {
    profileRequest.current++;
    setLoadingProfile(false);
    setProfile(null);
    setQuery("");
    setPage("discover");
  };

  const toggleAudio = async (track: Track) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audioLoadingId === track.id) return;
    if (currentTrack?.id === track.id && audio.getAttribute("src")) {
      try {
        if (audio.paused) await audio.play(); else audio.pause();
      } catch {
        toast("Audio playback could not start", "bad");
      }
      return;
    }
    const token = ++audioLoadTokenRef.current;
    audio.pause(); audio.removeAttribute("src"); audio.load();
    setCurrentTrack(track); setPlaying(false); setAudioLoadingId(track.id);
    try {
      const source = await loadPreviewAudio(track);
      if (token !== audioLoadTokenRef.current) return;
      audio.src = source;
      audio.load();
      await audio.play();
    } catch (error) {
      if (token === audioLoadTokenRef.current) {
        setPlaying(false);
        toast(String(error), "bad");
      }
    } finally {
      if (token === audioLoadTokenRef.current) setAudioLoadingId(null);
    }
  };

  const openProducer = (url: string) => {
    setPage("discover");
    setQuery(url);
    void loadProfile(url);
  };
  const isFollowed = (slug: string) => following.some(item => item.slug.toLowerCase() === slug.toLowerCase());
  const unfollow = ({ slug }: Producer) => setFollowing(items => items.filter(item => item.slug.toLowerCase() !== slug.toLowerCase()));
  const toggleFollow = ({ slug, name, avatarUrl, url }: Producer) => {
    if (isFollowed(slug)) unfollow({ slug, name, avatarUrl, url });
    else setFollowing(items => [{ slug, name, avatarUrl, url }, ...items]);
  };
  const actions: TrackActions = {
    onPlay: track => void toggleAudio(track), playingId: playing ? currentTrack?.id ?? null : null,
    loadingAudioId: audioLoadingId, downloadedIds, onDownload: runDownloads
  };

  return (
    <div className="app-root">
      <Titlebar page={page}/>
      <div className="app-frame">
        <Sidebar page={page} onNavigate={next => next === "discover" && page === "discover" ? showDiscover() : setPage(next)} queueCount={activeQueueCount(queue)}/>
        <main key={page} className={`main-content page-${page}`}>
          {page === "discover" && (
            <section className="discover-page">
              <div className={home ? "home-search" : "search-strip"}>
                {!home && <button className="back-button" onClick={showDiscover} aria-label="Back to Discover"><ChevronIcon/></button>}
                <SearchBox query={query} setQuery={setQuery} suggestions={suggestions} searching={searching} searchError={searchError} inputRef={searchInputRef}
                onChoose={(item) => { searchInputRef.current?.blur(); void loadProfile(item.url); }}
                onSubmit={() => { searchInputRef.current?.blur(); void submitSearch(); }}/>
              </div>
              {loadingProfile ? <LoadingProfile/> : profile ? (
                <ProfileView profile={profile} actions={actions} followed={isFollowed(profile.slug)} onFollow={() => toggleFollow(profile)}/>
              ) : <>
                <DiscoverArt/>
                <RecentProducers recent={recent} onOpen={openProducer} onClear={() => setRecent([])}/>
              </>}
            </section>
          )}
          {page === "following" && <FollowingPage producers={following} onOpen={openProducer} onUnfollow={unfollow} actions={actions}/>}
          {page === "queue" && <QueuePage items={queue} onRetry={runDownloads} onClear={() => setQueue((items) => items.filter((item) => !["saved", "skipped", "failed"].includes(item.status)))}/>}
          {page === "library" && <LibraryPage history={history} onClear={ids => setHistory(items => ids ? items.filter(item => !ids.has(item.id)) : [])}/>}
          {page === "settings" && <SettingsPage settings={settings} setSettings={setSettings}/>}
        </main>
      </div>
      {currentTrack && <MiniPlayer key={currentTrack.id} track={currentTrack} playing={playing} loading={audioLoadingId === currentTrack.id}
        audioRef={audioRef} onToggle={() => void toggleAudio(currentTrack)}/>}
      <audio ref={audioRef} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}/>
      <div className="toast-stack">{toasts.map((item) => <div className={`toast ${item.tone}`} key={item.id}><i/>{item.text}<button onClick={() => setToasts((items) => items.filter((entry) => entry.id !== item.id))}><CloseIcon size={13}/></button></div>)}</div>
    </div>
  );
}
