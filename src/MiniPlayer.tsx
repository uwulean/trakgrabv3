import { useEffect, useRef, useState, type RefObject } from "react";
import { PauseIcon, PlayIcon } from "./icons";
import type { Track } from "./types";

export function timeLabel(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Reduce the preview to a small peak envelope once. Resizing only needs
// to regroup the peaks to fit the available width.
export function envelope(samples: Float32Array, count: number) {
  const result = new Float32Array(count);
  for (let i = 0; i < samples.length; i++) {
    const index = Math.floor(i * count / samples.length);
    result[index] = Math.max(result[index], Math.abs(samples[i]));
  }
  return result;
}

async function readWaveform(src: string) {
  const bytes = Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), c => c.charCodeAt(0));
  const context = new OfflineAudioContext(1, 1, 11025);
  const audio = await context.decodeAudioData(bytes.buffer);
  return envelope(audio.getChannelData(0), 4096);
}

function Waveform({ peaks }: { peaks: Float32Array | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    if (!peaks) return;
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const context = canvas.getContext("2d");
      if (!context) return;
      context.scale(ratio, ratio);
      const bars = envelope(peaks, Math.max(1, Math.floor(width / 4)));
      const scale = Math.max(.01, ...bars);
      const step = width / bars.length;
      context.fillStyle = getComputedStyle(canvas).color;
      bars.forEach((peak, index) => {
        const h = Math.max(2, height * peak / scale);
        context.fillRect(index * step + .75, (height - h) / 2, step - 1.5, h);
      });
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [peaks]);
  return <canvas ref={ref} className="waveform" aria-hidden="true"/>;
}

export function MiniPlayer({ track, playing, loading, audioRef, onToggle }: {
  track: Track; playing: boolean; loading: boolean;
  audioRef: RefObject<HTMLAudioElement | null>; onToggle: () => void;
}) {
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [peaks, setPeaks] = useState<Float32Array | null>(null);

  useEffect(() => {
    const audio = audioRef.current!;
    const sync = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
      setPosition(audio.currentTime || 0);
    };
    sync();
    const events = ["loadedmetadata", "durationchange", "timeupdate", "seeked", "ended", "emptied"];
    events.forEach(event => audio.addEventListener(event, sync));
    return () => events.forEach(event => audio.removeEventListener(event, sync));
  }, [audioRef]);

  useEffect(() => {
    const src = audioRef.current?.getAttribute("src");
    if (loading || !src?.startsWith("data:audio/")) return;
    let disposed = false;
    // A codec that cannot be decoded by Web Audio can still use the native seek control.
    void readWaveform(src).then(data => { if (!disposed) setPeaks(data); }).catch(() => {});
    return () => { disposed = true; };
  }, [audioRef, loading]);

  return <div className="mini-player">
    <div className="mini-art">{track.imageUrl ? <img src={track.imageUrl} alt=""/> : track.artist.slice(0,1)}</div>
    <button className="player-button" aria-label={playing ? "Pause preview" : "Play preview"} onClick={onToggle} disabled={loading}>
      {loading ? <span className="search-spinner"/> : playing ? <PauseIcon size={19}/> : <PlayIcon className="play-triangle" size={19}/>}
    </button>
    <div className="mini-copy"><strong>{track.title}</strong><span>{track.artist}</span></div>
    <time>{timeLabel(position)}</time>
    <div className="timeline" style={{ "--played": `${duration ? Math.min(100, position / duration * 100) : 0}%` } as React.CSSProperties}>
      <Waveform peaks={peaks}/>
      <div className="seek-rail"><i/></div>
      <input aria-label="Seek track" type="range" min={0} max={duration} step="0.1" disabled={!duration}
        value={Math.min(position, duration)} aria-valuetext={`${timeLabel(position)} of ${timeLabel(duration)}`}
        onChange={event => {
          const time = event.currentTarget.valueAsNumber;
          if (duration && audioRef.current) {
            audioRef.current.currentTime = time;
            setPosition(time);
          }
        }}/>
    </div>
    <time>{timeLabel(duration)}</time>
  </div>;
}
