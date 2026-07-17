import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { downloadTrack, fetchProfile, getDefaultDownloadPath, loadPreviewAudio, searchArtists } from "./api";
import {
  CheckIcon, ChevronIcon, CloseIcon, CompassIcon, DownloadIcon, FolderIcon,
  LibraryIcon, LinkIcon, LogoMark, PauseIcon, PlayIcon, QueueIcon, RetryIcon, SearchIcon,
  SettingsIcon, TrashIcon
} from "./icons";
import type {
  AppSettings, ArtistSuggestion, DownloadProgress, HistoryItem, PageName, Profile, QueueItem, Track
} from "./types";
import { activeQueueCount, shortDate, uid } from "./utils";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "ink",
  accent: "pink",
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
  discover: "Artist grab",
  queue: "Download queue",
  library: "Library",
  settings: "Preferences"
};

interface ToastMessage { id: string; tone: "good" | "bad" | "neutral"; text: string }

function Titlebar({ page }: { page: PageName }) {
  const window = getCurrentWindow();
  const startDragging = (event: React.MouseEvent<HTMLElement>) => {
    if (event.button === 0) {
      event.preventDefault();
      void window.startDragging();
    }
  };
  return (
    <header className="titlebar">
      <div
        className="titlebar-drag-region"
        data-tauri-drag-region
        onMouseDown={startDragging}
        onDoubleClick={() => void window.toggleMaximize()}
      />
      <div className="titlebar-brand">
        <LogoMark size={25} />
        <span>TrakGrab</span>
        <span className="version-tag">3.0</span>
      </div>
      <div className="titlebar-context">{pageLabels[page]}</div>
      <div className="window-controls">
        <button aria-label="Minimize" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); void window.minimize(); }}><span className="minimize-mark" /></button>
        <button aria-label="Maximize" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); void window.toggleMaximize(); }}><span className="maximize-mark" /></button>
        <button className="window-close" aria-label="Close" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); void window.close(); }}><CloseIcon size={15} /></button>
      </div>
    </header>
  );
}

function Sidebar({ page, onNavigate, queueCount }: { page: PageName; onNavigate: (page: PageName) => void; queueCount: number }) {
  const nav = [
    { key: "discover" as const, label: "Grab", icon: CompassIcon },
    { key: "queue" as const, label: "Queue", icon: QueueIcon },
    { key: "library" as const, label: "Library", icon: LibraryIcon }
  ];
  return (
    <aside className="sidebar">
      <div className="nav-caption">Workspace</div>
      <nav>
        {nav.map(({ key, label, icon: NavIcon }) => (
          <button key={key} className={`nav-item ${page === key ? "active" : ""}`} onClick={() => onNavigate(key)}>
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
  query, setQuery, suggestions, searching, onChoose, onSubmit, inputRef
}: {
  query: string; setQuery: (value: string) => void; suggestions: ArtistSuggestion[]; searching: boolean;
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
        onBlur={() => window.setTimeout(() => setFocused(false), 150)}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmit();
          if (event.key === "Escape") { setQuery(""); inputRef.current?.blur(); }
        }}
        placeholder="Producer name, partial name, profile or track URL"
        autoComplete="off"
        spellCheck={false}
      />
      {searching ? <span className="search-spinner" /> : query ? (
        <button className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}><CloseIcon size={14} /></button>
      ) : <kbd>Ctrl K</kbd>}
      {focused && query.trim().length >= 2 && (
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
              <LinkIcon size={18} /><span>No producer suggestions yet. Paste a profile URL or press Enter to try this as a slug.</span>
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

function EmptyDiscover() {
  return (
    <div className="empty-discover">
      <div className="brand-stage">
        <div className="brand-orbits" aria-hidden="true"><i/><i/><i/><i/></div>
        <div className="brand-spectrum" aria-hidden="true">
          {Array.from({ length: 44 }, (_, index) => <i key={index} style={{ "--bar": `${18 + ((index * 17) % 72)}%` } as React.CSSProperties}/>) }
        </div>
        <LogoMark size={68}/>
        <h1>TrakGrab</h1>
        <div className="brand-glow" aria-hidden="true"/>
      </div>
    </div>
  );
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

function TrackRow({
  track, selected, onSelect, onPlay, isPlaying, audioLoading, downloaded, onDownload
}: {
  track: Track; selected: boolean; onSelect: () => void; onPlay: () => void; isPlaying: boolean;
  audioLoading: boolean; downloaded: boolean; onDownload: () => void;
}) {
  return (
    <article className={`track-row ${selected ? "selected" : ""}`}>
      <button className={`track-check ${selected ? "checked" : ""}`} onClick={onSelect} aria-label={`Select ${track.title}`}>
        {selected && <CheckIcon size={13}/>} 
      </button>
      <button className="cover-button" onClick={onPlay} aria-label={`${isPlaying ? "Pause" : "Play"} ${track.title}`}>
        {track.imageUrl ? <img src={track.imageUrl} alt="" loading="lazy" /> : <span>{track.artist.slice(0, 1)}</span>}
        <i>{audioLoading ? <span className="search-spinner"/> : isPlaying ? <PauseIcon size={17}/> : <PlayIcon size={17}/>}</i>
      </button>
      <div className="track-main">
        <strong title={track.title}>{track.title}</strong>
        <div className="track-tags">
          {track.tags.slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}
          {track.tags.length === 0 && <span>no tags</span>}
        </div>
      </div>
      <div className="track-bpm"><small>BPM</small><span>{track.bpm ?? "—"}</span></div>
      <div className={`availability ${downloaded ? "downloaded" : "ready"}`}>
        <i />{downloaded ? "Downloaded" : "Ready"}
      </div>
      <div className="track-actions">
        <button className={`icon-action ${downloaded ? "downloaded" : "primary"}`} onClick={onDownload} aria-label={downloaded ? "Download again" : "Download track"}>{downloaded ? <CheckIcon size={17}/> : <DownloadIcon size={17}/>}</button>
      </div>
    </article>
  );
}

function ProfileView({
  profile, selected, setSelected, filter, setFilter, sort, setSort,
  onPlay, playingId, loadingAudioId, downloadedIds, onDownload
}: {
  profile: Profile; selected: Set<number>; setSelected: React.Dispatch<React.SetStateAction<Set<number>>>;
  filter: string; setFilter: (value: string) => void;
  sort: string; setSort: (value: string) => void; onPlay: (track: Track) => void; playingId: number | null;
  loadingAudioId: number | null; downloadedIds: Set<number>; onDownload: (tracks: Track[]) => void;
}) {
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const rows = profile.tracks.filter((track) => !needle || `${track.title} ${track.tags.join(" ")}`.toLowerCase().includes(needle));
    return [...rows].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "bpm") return (a.bpm ?? 999) - (b.bpm ?? 999);
      return 0;
    });
  }, [profile, filter, sort]);
  const allTracks = profile.tracks;
  const allSelected = visible.length > 0 && visible.every((track) => selected.has(track.id));
  const selectedTracks = profile.tracks.filter((track) => selected.has(track.id));

  return (
    <div className="profile-view">
      <section className="profile-header-card">
        <div className="profile-avatar">
          {profile.avatarUrl ? <img src={profile.avatarUrl} alt="" /> : <span>{profile.name.slice(0, 1)}</span>}
        </div>
        <div className="profile-heading-copy">
          <div className="profile-handle">@{profile.slug}</div>
          <h2>{profile.name}</h2>
          <p>{profile.tracks.length} tracks · {profile.pagesScanned} pages</p>
        </div>
        <button className="primary-button profile-download-all" disabled={allTracks.length === 0} onClick={() => onDownload(allTracks)}>
          <DownloadIcon size={17}/> Download all {allTracks.length > 0 ? `(${allTracks.length})` : ""}
        </button>
      </section>

      <div className="catalogue-header">
        <div><span className="section-index">A</span><h3>Catalogue</h3><small>{visible.length} showing</small></div>
        <div className="catalogue-tools">
          <label className="mini-search"><SearchIcon size={16}/><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter tracks"/></label>
          <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort tracks">
            <option value="latest">Latest</option><option value="title">A–Z</option><option value="bpm">BPM</option>
          </select>
        </div>
      </div>

      <div className="track-table-head">
        <button className={`track-check ${allSelected ? "checked" : ""}`} onClick={() => {
          setSelected((previous) => {
            const next = new Set(previous);
            visible.forEach((track) => allSelected ? next.delete(track.id) : next.add(track.id));
            return next;
          });
        }}>{allSelected && <CheckIcon size={13}/>}</button>
        <span>Track</span><span/><span>BPM</span><span>Status</span><span/>
      </div>
      <div className="track-list">
        {visible.map((track) => (
          <TrackRow
            key={track.id} track={track} selected={selected.has(track.id)} isPlaying={playingId === track.id}
            audioLoading={loadingAudioId === track.id} downloaded={downloadedIds.has(track.id)}
            onSelect={() => setSelected((previous) => { const next = new Set(previous); next.has(track.id) ? next.delete(track.id) : next.add(track.id); return next; })}
            onPlay={() => onPlay(track)} onDownload={() => onDownload([track])}
          />
        ))}
        {visible.length === 0 && <div className="no-tracks"><SearchIcon size={22}/><strong>No tracks match these filters</strong><span>Try another word or show the full catalogue.</span></div>}
      </div>
      {selectedTracks.length > 0 && (
        <div className="selection-bar">
          <div><strong>{selectedTracks.length}</strong><span>selected</span></div>
          <button className="selection-clear" onClick={() => setSelected(new Set())}>Clear</button>
          <button className="primary-button" onClick={() => onDownload(selectedTracks)}><DownloadIcon size={17}/> Download selected</button>
        </div>
      )}
    </div>
  );
}

function QueuePage({ items, onRetry, onClear }: { items: QueueItem[]; onRetry: (track: Track) => void; onClear: () => void }) {
  const waiting = items.filter((item) => ["waiting", "checking", "downloading"].includes(item.status)).length;
  const unavailable = items.filter((item) => item.status === "failed").length;
  return (
    <section className="page-section queue-page">
      <div className="page-heading-row">
        <div><span className="page-kicker">CONTROL ROOM</span><h1>Download queue</h1><p>Every completed file is checked before it is marked saved.</p></div>
        {items.some((item) => ["saved", "skipped", "failed"].includes(item.status)) && <button className="quiet-button" onClick={onClear}><TrashIcon size={15}/> Clear finished</button>}
      </div>
      <div className="queue-summary">
        <article><span>In progress</span><strong>{waiting.toString().padStart(2, "0")}</strong></article>
        <article><span>Unavailable</span><strong>{unavailable.toString().padStart(2, "0")}</strong></article>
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
                {item.status === "failed" && <button onClick={() => onRetry(item.track)}>Retry <RetryIcon size={14}/></button>}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function LibraryPage({ history, onClear }: { history: HistoryItem[]; onClear: () => void }) {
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
        <div><span className="page-kicker">LOCAL ARCHIVE</span><h1>Library</h1><p>A quiet record of files TrakGrab saved directly.</p></div>
        <div className="library-toolbar">
          <div className="segmented library-view-filter"><button className={view === "tracks" ? "active" : ""} onClick={() => setView("tracks")}>Tracks</button><button className={view === "artists" ? "active" : ""} onClick={() => setView("artists")}>Artists</button></div>
          {history.length > 0 && <button className="quiet-button" onClick={onClear}><TrashIcon size={15}/> Clear history</button>}
        </div>
      </div>
      {history.length === 0 ? <div className="large-empty"><LibraryIcon size={28}/><h2>Your shelves are clear</h2><p>Completed downloads will be indexed here.</p></div> : view === "artists" ? (
        <div className="library-grid artist-library-grid">
          {artists.map((artist) => <button key={artist.artist.toLowerCase()} className="library-card artist-card" onClick={() => void revealItemInDir(artist.latestPath)}>
            <div className="library-art">{artist.imageUrl ? <img src={artist.imageUrl} alt=""/> : <span>{artist.artist.slice(0,1)}</span>}<div className="artist-count">{artist.count}</div><i><FolderIcon size={18}/></i></div>
            <strong>{artist.artist}</strong><span>{artist.count} {artist.count === 1 ? "track" : "tracks"} downloaded</span><small>Latest {shortDate(artist.latestAt)}</small>
          </button>)}
        </div>
      ) : (
        <div className="library-grid">
          {history.map((item) => <button key={item.id} className="library-card" onClick={() => void revealItemInDir(item.path)}>
            <div className="library-art">{item.imageUrl ? <img src={item.imageUrl} alt=""/> : <span>{item.artist.slice(0,1)}</span>}<i><FolderIcon size={18}/></i></div>
            <strong>{item.title}</strong><span>{item.artist}</span><small>{shortDate(item.savedAt)}</small>
          </button>)}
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
        <section className="settings-card appearance-card">
          <div className="settings-card-title"><span>01</span><div><h2>Appearance</h2><p>A softer surface, without visual noise.</p></div></div>
          <div className="setting-row"><div><strong>Canvas</strong><small>Dark ink or warm paper</small></div><div className="segmented"><button className={settings.theme === "ink" ? "active" : ""} onClick={() => update("theme", "ink")}>Ink</button><button className={settings.theme === "paper" ? "active" : ""} onClick={() => update("theme", "paper")}>Paper</button></div></div>
          <div className="setting-row"><div><strong>Accent</strong><small>Changes controls, motion and cursor detail</small></div><div className="accent-options">{(["pink", "blue", "red"] as const).map((accent) => <button key={accent} className={`${accent} ${settings.accent === accent ? "active" : ""}`} onClick={() => update("accent", accent)} aria-label={accent}><i/></button>)}</div></div>
          <div className="setting-row"><div><strong>Interface motion</strong><small>Transitions, ambient lines and page entry</small></div><Toggle checked={settings.motion} onChange={(value) => update("motion", value)}/></div>
        </section>

        <section className="settings-card file-card">
          <div className="settings-card-title"><span>02</span><div><h2>Files</h2><p>Where finished direct downloads land.</p></div></div>
          <label className="field-label">Download location</label>
          <button className="path-picker" onClick={() => void pickFolder()}><FolderIcon size={18}/><span>{settings.downloadDir || "Loading default Downloads folder…"}</span><ChevronIcon size={16}/></button>
          <label className="field-label" htmlFor="filename-template">Filename template</label>
          <input id="filename-template" className="settings-input" value={settings.filenameTemplate} onChange={(event) => update("filenameTemplate", event.target.value)} />
          <div className="token-row"><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{artist}`)}>{"{artist}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{title}`)}>{"{title}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{bpm}`)}>{"{bpm}"}</button><button onClick={() => update("filenameTemplate", `${settings.filenameTemplate}{id}`)}>{"{id}"}</button></div>
          <div className="setting-row compact"><div><strong>Artist subfolders</strong><small>Keep each producer in a separate folder</small></div><Toggle checked={settings.subfolderByArtist} onChange={(value) => update("subfolderByArtist", value)}/></div>
        </section>

        <section className="settings-card metadata-card">
          <div className="settings-card-title"><span>03</span><div><h2>File details</h2><p>Keep saved tracks neatly organized.</p></div></div>
          <div className="setting-row"><div><strong>Track information</strong><small>Title, artist, BPM and source link</small></div><Toggle checked={settings.embedMetadata} onChange={(value) => update("embedMetadata", value)}/></div>
          <div className="setting-row"><div><strong>Cover artwork</strong><small>Keep the original artwork with the saved file</small></div><Toggle checked={settings.embedCover} onChange={(value) => update("embedCover", value)}/></div>
          <div className="setting-row"><div><strong>Existing files</strong><small>What happens when a filename already exists</small></div><select value={settings.duplicatePolicy} onChange={(event) => update("duplicatePolicy", event.target.value as AppSettings["duplicatePolicy"])}><option value="skip">Skip</option><option value="rename">Keep both</option><option value="overwrite">Replace</option></select></div>
        </section>

        <section className="settings-card workflow-card">
          <div className="settings-card-title"><span>04</span><div><h2>Workflow</h2><p>Choose the pace and default catalogue view.</p></div></div>
          <div className="setting-row"><div><strong>Parallel checks</strong><small>{settings.concurrency} simultaneous queue workers</small></div><input type="range" min="1" max="4" value={settings.concurrency} onChange={(event) => update("concurrency", Number(event.target.value))}/></div>
        </section>
      </div>
    </section>
  );
}

function MiniPlayer({ track, playing, loading, progress, onToggle }: { track: Track; playing: boolean; loading: boolean; progress: number; onToggle: () => void }) {
  return (
    <div className="mini-player">
      <div className="mini-art">{track.imageUrl ? <img src={track.imageUrl} alt=""/> : track.artist.slice(0,1)}</div>
      <button className="player-button" onClick={onToggle} disabled={loading}>{loading ? <span className="search-spinner"/> : playing ? <PauseIcon size={17}/> : <PlayIcon size={17}/>}</button>
      <div className="mini-copy"><strong>{track.title}</strong><span>{track.artist}</span></div>
      <div className={`mini-wave ${playing ? "playing" : ""}`} aria-hidden="true">{Array.from({ length: 34 }, (_, index) => <i key={index} style={{ height: `${7 + ((index * 11) % 23)}px` }}/>)}</div>
      <div className="mini-time">{Math.round(progress)}%</div>
      <div className="mini-progress"><i style={{ width: `${progress}%` }}/></div>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<PageName>("discover");
  const [settings, setSettings] = useState<AppSettings>(() => loadStored("trakgrab.settings.v4", DEFAULT_SETTINGS));
  const [queue, setQueue] = useState<QueueItem[]>(() => loadStored("trakgrab.queue.v4", []));
  const [history, setHistory] = useState<HistoryItem[]>(() => loadStored("trakgrab.history.v3.3", []));
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<ArtistSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("latest");
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [audioLoadingId, setAudioLoadingId] = useState<number | null>(null);
  const [audioProgress, setAudioProgress] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioLoadTokenRef = useRef(0);
  const cursorDotRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const downloadedIds = useMemo(() => new Set(history.map((item) => item.trackId)), [history]);

  const toast = useCallback((text: string, tone: ToastMessage["tone"] = "neutral") => {
    const id = uid();
    setToasts((items) => [...items, { id, text, tone }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4200);
  }, []);

  useEffect(() => { localStorage.setItem("trakgrab.settings.v4", JSON.stringify(settings)); }, [settings]);
  useEffect(() => { localStorage.setItem("trakgrab.queue.v4", JSON.stringify(queue)); }, [queue]);
  useEffect(() => { localStorage.setItem("trakgrab.history.v3.3", JSON.stringify(history)); }, [history]);
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.dataset.accent = settings.accent;
    document.documentElement.classList.toggle("reduce-motion", !settings.motion);
  }, [settings.theme, settings.accent, settings.motion]);
  useEffect(() => {
    const dot = cursorDotRef.current;
    if (!dot) return;
    const move = (event: PointerEvent) => {
      dot.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0) translate(-50%, -50%)`;
      dot.classList.add("visible");
    };
    const leave = () => dot.classList.remove("visible");
    const down = () => dot.classList.add("pressed");
    const up = () => dot.classList.remove("pressed");
    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("mouseleave", leave);
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
    };
  }, []);
  useEffect(() => {
    if (!settings.downloadDir) void getDefaultDownloadPath().then((path) => setSettings((value) => ({ ...value, downloadDir: path }))).catch(() => undefined);
  }, [settings.downloadDir]);

  useEffect(() => {
    const value = query.trim();
    if (value.length < 2) { setSuggestions([]); setSearching(false); return; }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchArtists(value).then((results) => { if (!cancelled) setSuggestions(results); })
        .catch(() => { if (!cancelled) setSuggestions([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 330);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setPage("discover"); window.setTimeout(() => searchInputRef.current?.focus(), 0); }
      if (event.code === "Space" && currentTrack && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); void toggleAudio(currentTrack); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    let stop: (() => void) | undefined;
    void listen<DownloadProgress>("download-progress", ({ payload }) => {
      setQueue((items) => items.map((item) => item.track.id === payload.trackId && ["checking", "downloading"].includes(item.status)
        ? { ...item, status: "downloading", progress: Math.max(0, Math.min(100, payload.percent)), message: payload.total ? `${Math.round(payload.percent)}% received` : "Receiving file…" }
        : item));
    }).then((unlisten) => { stop = unlisten; });
    return () => stop?.();
  }, []);

  const loadProfile = useCallback(async (input: string) => {
    if (!input.trim()) return;
    setLoadingProfile(true); setSuggestions([]); setSelected(new Set()); setFilter("");
    try {
      const result = await fetchProfile(input.trim());
      setProfile(result); setQuery(result.name);
      toast(`${result.tracks.length} verified tracks loaded`, "good");
    } catch (error) {
      toast(String(error), "bad");
    } finally {
      setLoadingProfile(false);
    }
  }, [toast]);

  const submitSearch = () => {
    searchInputRef.current?.blur();
    const close = suggestions[0];
    if (close && close.score >= 82) void loadProfile(close.url);
    else void loadProfile(query);
  };

  const updateQueue = useCallback((id: string, patch: Partial<QueueItem>) => {
    setQueue((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
  }, []);

  const runDownloads = useCallback(async (tracks: Track[]) => {
    const unique = tracks.filter((track, index) => track.verifiedProfile && track.previewUrl && tracks.findIndex((candidate) => candidate.id === track.id) === index);
    if (unique.length === 0) { toast("No downloadable tracks are selected", "bad"); return; }
    const activeIds = new Set(queue.filter((item) => ["waiting", "checking", "downloading"].includes(item.status)).map((item) => item.track.id));
    const pending = unique.filter((track) => !activeIds.has(track.id)).map((track) => ({
      id: uid(), track, status: "waiting" as const, progress: 0, message: "Waiting for a worker", addedAt: new Date().toISOString()
    }));
    if (pending.length === 0) { toast("Those tracks are already in the queue"); return; }
    setQueue((items) => [...pending, ...items]);
    setSelected(new Set());
    setPage("queue");
    toast(`${pending.length} ${pending.length === 1 ? "track" : "tracks"} added to the queue`, "good");
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const item = pending[cursor++];
        updateQueue(item.id, { status: "checking", message: "Validating artist and audio source…" });
        try {
          const outcome = await downloadTrack(item.track, settings);
          if (outcome.status === "saved" && outcome.path) {
            updateQueue(item.id, { status: "saved", progress: 100, path: outcome.path, message: outcome.message });
            setHistory((items) => [{ id: uid(), trackId: item.track.id, title: item.track.title, artist: item.track.artist, imageUrl: item.track.imageUrl, path: outcome.path!, savedAt: new Date().toISOString() }, ...items.filter((entry) => entry.trackId !== item.track.id)].slice(0, 250));
          } else if (outcome.status === "skipped") {
            updateQueue(item.id, { status: "skipped", message: outcome.message });
          } else {
            updateQueue(item.id, { status: "failed", message: outcome.message });
          }
        } catch (error) {
          updateQueue(item.id, { status: "failed", message: String(error) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(settings.concurrency, pending.length) }, () => worker()));
  }, [queue, settings, toast, updateQueue]);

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
    setCurrentTrack(track); setPlaying(false); setAudioProgress(0); setAudioLoadingId(track.id);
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

  return (
    <div className="app-root">
      <Titlebar page={page}/>
      <div className="app-frame">
        <Sidebar page={page} onNavigate={setPage} queueCount={activeQueueCount(queue)}/>
        <main className={`main-content page-${page}`}>
          {page === "discover" && (
            <section className="discover-page">
              <SearchBox query={query} setQuery={setQuery} suggestions={suggestions} searching={searching} inputRef={searchInputRef}
                onChoose={(item) => { searchInputRef.current?.blur(); void loadProfile(item.url); }} onSubmit={submitSearch}/>
              {loadingProfile ? <LoadingProfile/> : profile ? (
                <ProfileView profile={profile} selected={selected} setSelected={setSelected} filter={filter} setFilter={setFilter}
                  sort={sort} setSort={setSort} onPlay={(track) => void toggleAudio(track)}
                  playingId={playing ? currentTrack?.id ?? null : null} loadingAudioId={audioLoadingId} downloadedIds={downloadedIds} onDownload={(tracks) => void runDownloads(tracks)}/>
              ) : <EmptyDiscover/>}
            </section>
          )}
          {page === "queue" && <QueuePage items={queue} onRetry={(track) => void runDownloads([track])} onClear={() => setQueue((items) => items.filter((item) => !["saved", "skipped", "failed"].includes(item.status)))}/>} 
          {page === "library" && <LibraryPage history={history} onClear={() => setHistory([])}/>} 
          {page === "settings" && <SettingsPage settings={settings} setSettings={setSettings}/>} 
        </main>
      </div>
      {currentTrack && <MiniPlayer track={currentTrack} playing={playing} loading={audioLoadingId === currentTrack.id} progress={audioProgress} onToggle={() => void toggleAudio(currentTrack)}/>} 
      <audio ref={audioRef} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onTimeUpdate={(event) => {
        const element = event.currentTarget;
        setAudioProgress(element.duration ? element.currentTime * 100 / element.duration : 0);
      }}/>
      <div ref={cursorDotRef} className="cursor-dot" aria-hidden="true"/>
      <div className="toast-stack">{toasts.map((item) => <div className={`toast ${item.tone}`} key={item.id}><i/>{item.text}<button onClick={() => setToasts((items) => items.filter((entry) => entry.id !== item.id))}><CloseIcon size={13}/></button></div>)}</div>
    </div>
  );
}
