import { useState } from "react";
import { CheckIcon } from "./icons";
import type { AppSettings } from "./types";

const colors = {
  pink: "#ff6fae", coral: "#ff876b", gold: "#f6c453", lime: "#b5da72", mint: "#50d8b1",
  sky: "#56cbee", blue: "#5aa9ff", purple: "#b194ff", red: "#ff5f67", silver: "#d6d6d6"
};
export function accentHex(value: string) {
  return Object.hasOwn(colors, value) ? colors[value as keyof typeof colors] :
    /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : colors.pink;
}

export function accentInk(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const channel = parseInt(color.slice(i, i + 2), 16) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b > .179 ? "#080808" : "#ffffff";
}

export function Appearance({ settings, update }: {
  settings: AppSettings;
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}) {
  const accent = accentHex(settings.accent);
  const [draft, setDraft] = useState<string | null>(null);
  const choose = (color: string) => { setDraft(null); update("accent", color); };
  return <section className="settings-card appearance-card">
    <div className="settings-card-title"><div><h2>Appearance</h2><p>Changes apply immediately.</p></div></div>
    <div className="setting-row">
      <strong>Theme</strong>
      <div className="segmented">
        {(["ink", "black", "paper"] as const).map(theme => <button key={theme} className={settings.theme === theme ? "active" : ""}
          aria-pressed={settings.theme === theme} onClick={() => update("theme", theme)}>{theme === "ink" ? "Dark" : theme === "black" ? "Black" : "Paper"}</button>)}
      </div>
    </div>
    <div className="palette">
      <div className="color-row"><strong>Accent color</strong>
        <input type="color" value={accent} aria-label="Custom accent color" onChange={event => choose(event.target.value)}/>
        <input className="hex-input" aria-label="Hex color" value={draft ?? accent.toUpperCase()} maxLength={7}
          onChange={event => {
            const raw = event.target.value;
            setDraft(raw);
            if (/^#?[\da-f]{6}$/i.test(raw)) update("accent", "#" + raw.replace("#", "").toLowerCase());
          }}
          onBlur={() => setDraft(null)} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}/>
      </div>
      <div className="swatches">
        {Object.entries(colors).map(([name, color]) => <button key={name} aria-label={name} title={name}
          aria-pressed={accent === color} style={{backgroundColor: color, color: accentInk(color)}}
          onClick={() => choose(color)}>{accent === color && <CheckIcon size={16}/>}</button>)}
      </div>
    </div>
    {(["compact", "motion"] as const).map(key => {
      const label = key === "compact" ? "Compact track rows" : "Interface motion";
      return <div key={key} className="setting-row compact"><strong>{label}</strong>
        <button className={`toggle ${settings[key] ? "on" : ""}`} role="switch" aria-label={label} aria-checked={settings[key]}
          onClick={() => update(key, !settings[key])}><i/></button></div>;
    })}
  </section>;
}
