import { useEffect, useMemo, useState } from "react";
import { fetchProfile } from "./api";
import { CheckIcon, DownloadIcon, HeartIcon, PauseIcon, PlayIcon, RetryIcon, SearchIcon } from "./icons";
import type { Producer, Profile, Track } from "./types";

export interface TrackActions {
  onPlay: (track: Track) => void;
  playingId: number | null;
  loadingAudioId: number | null;
  downloadedIds: Set<number>;
  onDownload: (tracks: Track[]) => void;
}

export function remaining(tracks: Track[], downloaded: Set<number>) {
  return tracks.filter(track => !downloaded.has(track.id));
}

function TrackTable({ tracks, actions, feed = false }: {
  tracks: Track[]; actions: TrackActions; feed?: boolean;
}) {
  const [selected, setSelected] = useState(new Set<number>());
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("latest");
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const rows = tracks.filter(track => !needle || [track.title, track.artist, ...track.tags].join(" ").toLowerCase().includes(needle));
    if (sort === "title") rows.sort((a, b) => a.title.localeCompare(b.title));
    if (sort === "bpm") rows.sort((a, b) => (a.bpm ?? 999) - (b.bpm ?? 999));
    return rows;
  }, [tracks, filter, sort]);

  const allSelected = visible.length > 0 && visible.every(track => selected.has(track.id));
  const chosen = tracks.filter(track => selected.has(track.id));
  function toggle(rows: Track[], remove: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      rows.forEach(track => remove ? next.delete(track.id) : next.add(track.id));
      return next;
    });
  }

  return (
    <div className="track-table">
      <div className="catalogue-header">
        <div><h3>{feed ? "Activity feed" : "Catalogue"}</h3><small>{visible.length} showing</small></div>
        <div className="catalogue-tools">
          <label className="mini-search"><SearchIcon size={16}/><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filter tracks"/></label>
          <select value={sort} onChange={event => setSort(event.target.value)} aria-label="Sort tracks">
            <option value="latest">Latest</option><option value="title">A–Z</option><option value="bpm">BPM</option>
          </select>
        </div>
      </div>
      <div className="track-toolbar">
        {chosen.length > 0 && <div className="selection-bar">
          <strong>{chosen.length} selected</strong>
          <button className="selection-clear" onClick={() => setSelected(new Set())}>Clear selection</button>
          <button className="primary-button" onClick={() => { actions.onDownload(chosen); setSelected(new Set()); }}>
            <DownloadIcon size={16}/> Download selected ({chosen.length})
          </button>
        </div>}
        <div className="track-table-head">
          <button aria-label="Select all visible tracks" aria-pressed={allSelected} disabled={!visible.length}
            className={`track-check ${allSelected ? "checked" : ""}`} onClick={() => toggle(visible, allSelected)}>
            {allSelected && <CheckIcon size={13}/>}
          </button>
          <span>Track</span><span>BPM</span><span>Status</span><span/>
        </div>
      </div>
      <div className="track-list">
        {visible.map(track => <TrackRow key={track.id} track={track} selected={selected.has(track.id)}
          onSelect={() => toggle([track], selected.has(track.id))} showArtist={feed}
          onPlay={() => actions.onPlay(track)} isPlaying={actions.playingId === track.id}
          audioLoading={actions.loadingAudioId === track.id} downloaded={actions.downloadedIds.has(track.id)}
          onDownload={() => actions.onDownload([track])}/>)}
        {!visible.length && <div className="no-tracks"><SearchIcon size={22}/><strong>{filter ? "No tracks match this filter" : "No tracks available"}</strong></div>}
      </div>
    </div>
  );
}

export function ProfileView({ profile, actions, followed, onFollow }: {
  profile: Profile; actions: TrackActions; followed: boolean; onFollow: () => void;
}) {
  const rest = remaining(profile.tracks, actions.downloadedIds);
  return <div className="profile-view">
    <section className="profile-header-card">
      <div className="profile-avatar">
        {profile.avatarUrl ? <img src={profile.avatarUrl} alt="" /> : profile.name.slice(0, 1)}
      </div>
      <div className="profile-heading-copy">
        <div className="profile-handle">@{profile.slug}</div>
        <div className="artist-title">
          <h2 title={profile.name}>{profile.name}</h2>
          <button className="follow-button" aria-pressed={followed} onClick={onFollow}>
            <HeartIcon size={15}/>{followed ? "Following" : "Follow"}
          </button>
        </div>
        <p>{profile.tracks.length} tracks · {profile.pagesScanned} {profile.pagesScanned === 1 ? "page" : "pages"}</p>
      </div>
      <div className="profile-actions">
        <button className="quiet-button" disabled={!rest.length} onClick={() => actions.onDownload(rest)}>
          Download the rest ({rest.length})
        </button>
        <button className="primary-button profile-download-all" disabled={!profile.tracks.length} onClick={() => actions.onDownload(profile.tracks)}>
          <DownloadIcon size={16}/> Download all ({profile.tracks.length})
        </button>
      </div>
    </section>
    <TrackTable tracks={profile.tracks} actions={actions}/>
  </div>;
}

export function feedTracks(profiles: Profile[], downloaded: Set<number>) {
  const unique = new Map<number, Track>();
  for (const profile of profiles) {
    for (const track of profile.tracks) {
      if (track.verifiedProfile && !downloaded.has(track.id)) unique.set(track.id, track);
    }
  }
  return [...unique.values()].sort((a, b) =>
    (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0) || b.id - a.id);
}

export function FollowingPage({ producers, onOpen, onUnfollow, actions }: {
  producers: Producer[]; onOpen: (url: string) => void;
  onUnfollow: (producer: Producer) => void; actions: TrackActions;
}) {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailures([]);
    setLoading(true);
    setProfiles([]);
    let cursor = 0;
    async function worker() {
      while (!cancelled && cursor < producers.length) {
        const producer = producers[cursor++];
        try {
          const profile = await fetchProfile(producer.url);
          if (!cancelled) setProfiles(current => [...current, profile]);
        } catch {
          if (!cancelled) setFailures(current => [...current, producer.name]);
        }
      }
    }
    const timer = window.setTimeout(() => {
      void Promise.all([worker(), worker()]).then(() => { if (!cancelled) setLoading(false); });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [producers, refresh]);

  const tracks = useMemo(() => feedTracks(profiles, actions.downloadedIds), [profiles, actions.downloadedIds]);
  return <section className="page-section following-page">
    <div className="page-heading-row">
      <div><h1>Following</h1><p>{producers.length} {producers.length === 1 ? "producer" : "producers"} followed on this device</p></div>
      {!!producers.length && <button className="quiet-button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>
        <RetryIcon size={15}/> {loading ? "Checking…" : "Refresh"}
      </button>}
    </div>
    {!producers.length ? <div className="large-empty"><HeartIcon size={30}/><h2>Follow your first producer</h2><p>Open a profile in Discover and click Follow.</p></div> : <>
      <div className="follow-grid">
        {producers.map(producer => <div className="follow-card" key={producer.slug}>
          <button className="producer-link" onClick={() => onOpen(producer.url)}>
            <Avatar producer={producer}/><strong>{producer.name}</strong><small>@{producer.slug}</small>
          </button>
          <button className="unfollow" aria-label={`Unfollow ${producer.name}`} title="Unfollow" onClick={() => onUnfollow(producer)}><HeartIcon size={16}/></button>
        </div>)}
      </div>
      <div className="feed-summary">
        <span role="status">{loading ? `Checking catalogues · ${profiles.length + failures.length} of ${producers.length}` :
          `${tracks.length} ${tracks.length === 1 ? "track" : "tracks"} not yet downloaded`}</span>
        <button className="primary-button" disabled={loading || !tracks.length} onClick={() => actions.onDownload(tracks)}>
          <DownloadIcon size={16}/>{failures.length ? "Download available" : "Download all"} ({tracks.length})
        </button>
      </div>
      {!!failures.length && <p role="alert" className="feed-warning">Couldn't load {failures.join(", ")}. Refresh to retry.</p>}
      {tracks.length ? <TrackTable tracks={tracks} actions={actions} feed/> :
        !loading && !failures.length && <div className="large-empty"><CheckIcon size={30}/><h2>You're up to date</h2><p>No tracks left to download.</p></div>}
    </>}
  </section>;
}

export function Avatar({ producer }: { producer: Producer }) {
  return <span className="producer-avatar">{producer.avatarUrl ? <img src={producer.avatarUrl} alt=""/> : producer.name.slice(0, 1)}</span>;
}

function TrackRow({
  track, selected, showArtist, onSelect, onPlay, isPlaying, audioLoading, downloaded, onDownload
}: {
  track: Track; showArtist: boolean; selected: boolean; onSelect: () => void; onPlay: () => void; isPlaying: boolean;
  audioLoading: boolean; downloaded: boolean; onDownload: () => void;
}) {
  return (
    <article className={`track-row ${selected ? "selected" : ""}`}>
      <button className={`track-check ${selected ? "checked" : ""}`} aria-pressed={selected} onClick={onSelect} aria-label={`Select ${track.title}`}>
        {selected && <CheckIcon size={13}/>}
      </button>
      <button className="cover-button" onClick={onPlay} aria-label={`${isPlaying ? "Pause" : "Play"} ${track.title}`}>
        {track.imageUrl ? <img src={track.imageUrl} alt="" loading="lazy" /> : <span>{track.artist.slice(0, 1)}</span>}
        <i>{audioLoading ? <span className="search-spinner"/> : isPlaying ? <PauseIcon size={17}/> : <PlayIcon size={17}/>}</i>
      </button>
      <div className="track-main">
        <strong title={track.title}>{track.title}</strong>
        <div className="track-tags">
          {showArtist && <span className="byline">{track.artist}</span>}
          {track.tags.slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}
          {!showArtist && track.tags.length === 0 && <span>no tags</span>}
        </div>
      </div>
      <div className="track-bpm"><span>{track.bpm ?? "—"}</span></div>
      <div className={`availability ${downloaded ? "downloaded" : "ready"}`}>
        <i />{downloaded ? "Downloaded" : "Ready"}
      </div>
      <div className="track-actions">
        <button className={`icon-action ${downloaded ? "downloaded" : "primary"}`} onClick={onDownload} aria-label={downloaded ? "Download again" : "Download track"}>{downloaded ? <CheckIcon size={17}/> : <DownloadIcon size={17}/>}</button>
      </div>
    </article>
  );
}
