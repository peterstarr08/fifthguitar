"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import "./uilab.css";

/*
 * UI style lab (dev only, /ui-lab): the Composer's chrome (toolbar, tracks, arrangement, rig with dials, EQ, mixer, controls) drawn
 * from mock data under several dark themes. A theme is just CSS variables in uilab.css (`[data-theme=...]`), so the one you pick
 * can be ported to the real app by mapping those tokens onto composer.css.
 */

const THEMES = [
  { id: "graphite", name: "Studio Graphite", blurb: "Neutral charcoal, warm amber. The current look, refined.", sw: ["#14161a", "#22262d", "#f5a524", "#5ec8a0"] },
  { id: "midnight", name: "Midnight Indigo", blurb: "Deep blue-black, glassy panels, violet and cyan.", sw: ["#0c0e1a", "#1a1e36", "#8b7bff", "#4fd8ff"] },
  { id: "neon", name: "Neon Console", blurb: "Near-black, sharp edges, magenta and cyan glow.", sw: ["#08080c", "#16151f", "#ff3d9a", "#2ef2ff"] },
  { id: "tube", name: "Warm Tube", blurb: "Brown-black, brass and copper, vintage amp feel.", sw: ["#14100d", "#2a211b", "#e0a458", "#c8693c"] },
  { id: "carbon", name: "Carbon Teal", blurb: "Flat, minimal, quiet; one teal accent (Ableton-ish).", sw: ["#121416", "#1d2124", "#2dd4bf", "#7dd3fc"] },
  { id: "noir", name: "Rose Noir", blurb: "True black, soft rounded shapes, rose red.", sw: ["#0b0a0c", "#1c1a1f", "#ff5c7a", "#ffb86b"] },
] as const;
const BTNS = [["soft", "Soft"], ["raised", "Raised"], ["flat", "Flat"], ["outline", "Outline"]] as const;
const RADII = [["sharp", "Sharp"], ["med", "Medium"], ["round", "Round"]] as const;
const DENS = [["compact", "Compact"], ["cozy", "Cozy"]] as const;

type Id = (typeof THEMES)[number]["id"];

/** Rotary dial: drag up / down, double-click resets. */
function Dial({ label, v, set, def = 0.5, size = 54, fmt }: { label: string; v: number; set: (x: number) => void; def?: number; size?: number; fmt?: (x: number) => string }) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const R = size / 2 - 5;
  const c = size / 2;
  const pt = (deg: number, r: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(a), c + r * Math.sin(a)] as const;
  };
  const arc = (d0: number, d1: number) => {
    const [x0, y0] = pt(d0, R);
    const [x1, y1] = pt(d1, R);
    return `M${x0} ${y0} A${R} ${R} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const ang = -135 + v * 270;
  const [ix, iy] = pt(ang, R - 7);
  const [ox, oy] = pt(ang, R - 1);
  return (
    <div className="ul-dial" style={{ width: size + 14 }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="slider"
        aria-label={label}
        aria-valuenow={Math.round(v * 100)}
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, v };
        }}
        onPointerMove={(e) => {
          if (drag.current) set(Math.max(0, Math.min(1, drag.current.v + (drag.current.y - e.clientY) / (e.shiftKey ? 600 : 150))));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => set(def)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowRight") set(Math.min(1, v + 0.02));
          if (e.key === "ArrowDown" || e.key === "ArrowLeft") set(Math.max(0, v - 0.02));
        }}
      >
        <circle className="ul-dial-body" cx={c} cy={c} r={R - 3} />
        <path className="ul-dial-track" d={arc(-135, 135)} />
        {v > 0.004 && <path className="ul-dial-val" d={arc(-135, ang)} />}
        <line className="ul-dial-tick" x1={ix} y1={iy} x2={ox} y2={oy} />
      </svg>
      <b>{fmt ? fmt(v) : Math.round(v * 100)}</b>
      <small>{label}</small>
    </div>
  );
}

const rnd = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function MiniNotes({ seed, w, h, n = 26 }: { seed: number; w: number; h: number; n?: number }) {
  const r = rnd(seed);
  const rows = 10;
  const notes = Array.from({ length: n }, (_, i) => ({ x: (i / n) * w * 0.95 + r() * 4, y: Math.floor(r() * rows) * (h / rows), l: 5 + r() * 18 }));
  return (
    <svg className="ul-notes" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {notes.map((n, i) => <rect key={i} x={+n.x.toFixed(1)} y={+(n.y + 1).toFixed(1)} width={+n.l.toFixed(1)} height={+(h / rows - 2).toFixed(1)} rx="1.5" />)}
    </svg>
  );
}
function Wave({ seed, w, h }: { seed: number; w: number; h: number }) {
  const r = rnd(seed);
  let d = "";
  for (let x = 0; x < w; x += 3) {
    const a = (0.25 + 0.75 * Math.abs(Math.sin(x / 40 + seed))) * (0.4 + r() * 0.6) * (h / 2 - 2);
    d += `M${x} ${(h / 2 - a).toFixed(1)}V${(h / 2 + a).toFixed(1)}`; // rounded: Math.sin differs in the last digit between Node and the browser (hydration)
  }
  return (
    <svg className="ul-wave" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const Btn = ({ children, kind = "", on, ...rest }: { children: React.ReactNode; kind?: string; on?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button className={`ul-btn ${kind}${on ? " on" : ""}`} aria-pressed={on} {...rest}>
    {children}
  </button>
);

function Toolbar() {
  const [play, setPlay] = useState(false);
  const [tool, setTool] = useState("draw");
  const [tg, setTg] = useState({ Click: false, Loop: true, Follow: true, Snap: true });
  return (
    <div className="ul-toolbar">
      <div className="ul-group">
        <Btn kind="primary round" onClick={() => setPlay(!play)} aria-label="Play">{play ? "❚❚" : "▶"}</Btn>
        <Btn kind="round" aria-label="Stop">■</Btn>
        <Btn kind="round rec" aria-label="Record">●</Btn>
      </div>
      <div className="ul-lcd" aria-label="Position"><b>012.3.1</b><small>00:24.6</small></div>
      <label className="ul-field">BPM <input type="number" defaultValue={128} /></label>
      <label className="ul-field">Sig <select defaultValue="4/4"><option>4/4</option><option>3/4</option><option>6/8</option></select></label>
      <div className="ul-seg" role="group" aria-label="Tool">
        {["draw", "select", "erase"].map((t) => <button key={t} className={tool === t ? "on" : ""} onClick={() => setTool(t)}>{t}</button>)}
      </div>
      <div className="ul-group">
        {(Object.keys(tg) as (keyof typeof tg)[]).map((k) => <Btn key={k} on={tg[k]} onClick={() => setTg({ ...tg, [k]: !tg[k] })}>{k}</Btn>)}
      </div>
      <Btn kind="ghost" className="ul-right">Rig</Btn>
      <Btn kind="ghost">Mixer</Btn>
    </div>
  );
}

const TRACKS = [
  { n: "Lead guitar", k: "Guitar · Overdrive", c: "var(--c1)", seed: 3 },
  { n: "Rhythm DI", k: "Guitar · Clean", c: "var(--c2)", seed: 7 },
  { n: "Bass", k: "Bass · Finger", c: "var(--c3)", seed: 11 },
  { n: "Drums", k: "Drums · TR-808", c: "var(--c4)", seed: 17 },
];

function Arrange() {
  return (
    <div className="ul-arr">
      <div className="ul-tracklist">
        {TRACKS.map((t, i) => (
          <div key={t.n} className={`ul-track${i === 0 ? " sel" : ""}`}>
            <span className="ul-swatch" style={{ background: t.c }}>{i + 1}</span>
            <div className="ul-tname"><b>{t.n}</b><small>{t.k}</small></div>
            <div className="ul-ms"><button className={i === 2 ? "m on" : "m"}>M</button><button className={i === 1 ? "s on" : "s"}>S</button></div>
          </div>
        ))}
      </div>
      <div className="ul-lanes">
        <div className="ul-ruler">{Array.from({ length: 12 }, (_, i) => <span key={i}>{i + 1}</span>)}<i className="ul-selband" /></div>
        {TRACKS.map((t, i) => (
          <div key={t.n} className="ul-lane">
            <div className="ul-clip" style={{ left: "2%", width: "30%", "--cc": t.c } as CSSProperties}><em>{t.n}</em>{i === 1 ? <Wave seed={t.seed} w={300} h={44} /> : <MiniNotes seed={t.seed} w={300} h={44} />}</div>
            <div className="ul-clip" style={{ left: "36%", width: "26%", "--cc": t.c } as CSSProperties}><em>{t.n} 2</em>{i === 1 ? <Wave seed={t.seed + 1} w={260} h={44} /> : <MiniNotes seed={t.seed + 1} w={260} h={44} n={18} />}</div>
            {i < 2 && <div className="ul-clip" style={{ left: "66%", width: "20%", "--cc": t.c } as CSSProperties}><em>{t.n} 3</em><MiniNotes seed={t.seed + 5} w={200} h={44} n={12} /></div>}
          </div>
        ))}
        <i className="ul-playhead" />
      </div>
    </div>
  );
}

function EqMock() {
  const pts: [number, number, string][] = [[50, 52, "var(--c3)"], [150, 40, "var(--c1)"], [290, 66, "var(--c2)"], [420, 30, "var(--c4)"]];
  return (
    <svg className="ul-eq" viewBox="0 0 520 120" preserveAspectRatio="none" role="img" aria-label="EQ curve">
      <defs>
        <linearGradient id="ul-eqfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--accent)" stopOpacity=".35" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></linearGradient>
      </defs>
      {[20, 40, 60, 80, 100].map((y) => <line key={y} className="ul-grid" x1="0" x2="520" y1={y} y2={y} />)}
      {[65, 130, 195, 260, 325, 390, 455].map((x) => <line key={x} className="ul-grid" y1="0" y2="120" x1={x} x2={x} />)}
      <path className="ul-spec" d="M0 120 L0 80 C40 70 70 50 110 56 S190 40 230 62 S330 36 380 70 S470 90 520 100 L520 120Z" />
      <path className="ul-curve-fill" d="M0 62 C60 62 90 52 150 40 S250 70 290 66 S380 30 420 30 S500 62 520 62 L520 120 L0 120Z" fill="url(#ul-eqfill)" />
      <path className="ul-curve" d="M0 62 C60 62 90 52 150 40 S250 70 290 66 S380 30 420 30 S500 62 520 62" />
      {pts.map(([x, y, c], i) => <circle key={i} className={i === 1 ? "ul-pt sel" : "ul-pt"} cx={x} cy={y} r={i === 1 ? 6.5 : 5} style={{ fill: c, stroke: c }} />)}
    </svg>
  );
}

const CHAIN = [
  { s: "Gate", cat: "dyn", on: true, t: "-60 dB" },
  { s: "Amp", cat: "drive", on: true, t: "Crunch" },
  { s: "Drive", cat: "drive", on: false, t: "off" },
  { s: "Delay", cat: "time", on: true, t: "340 ms" },
  { s: "Reverb", cat: "time", on: true, t: "2.5 s" },
  { s: "EQ", cat: "tone", on: true, t: "4 bands" },
];

function Rig() {
  const [sel, setSel] = useState(1);
  const [k, setK] = useState([0.55, 0.4, 0.62, 0.5, 0.35, 0.7, 0.45]);
  const set = (i: number) => (x: number) => setK(k.map((v, j) => (j === i ? x : v)));
  const names = ["Gain", "Push", "Bass", "Mid", "Treble", "Presence", "Level"];
  return (
    <div className="ul-rig">
      <div className="ul-presets">
        <span className="ul-cap">Chain preset</span>
        <select defaultValue="b"><optgroup label="Clean"><option value="a">Clean + chorus + space</option></optgroup><optgroup label="Crunch"><option value="b">Blues crunch + verb</option></optgroup></select>
        <Btn kind="mini">Save chain as…</Btn><Btn kind="mini">Export</Btn><Btn kind="mini">Import</Btn>
      </div>
      <div className="ul-flow">
        <button className="ul-tile src"><b>Source</b><small>Overdrive guitar</small></button>
        {CHAIN.map((d, i) => (
          <span key={d.s} className="ul-link">
            <i className="ul-wire" />
            <button className={`ul-tile cat-${d.cat}${d.on ? "" : " off"}${sel === i ? " sel" : ""}`} onClick={() => setSel(i)}>
              <i className={`ul-led${d.on ? " on" : ""}`} /><b>{d.s}</b><small>{d.t}</small>
            </button>
          </span>
        ))}
        <i className="ul-wire" />
        <button className="ul-tile out"><b>Output</b><small>-3 dB · C</small></button>
      </div>
      <div className="ul-editor">
        <div className="ul-ehead"><b>{CHAIN[sel].s}</b><span className="ul-chip">{CHAIN[sel].cat}</span><div className="ul-seg small"><button className="on">Crunch</button><button>Lead</button><button>Hi-gain</button></div></div>
        <div className="ul-dials">{names.map((n, i) => <Dial key={n} label={n} v={k[i]} set={set(i)} size={58} />)}</div>
      </div>
      <div className="ul-eqwrap"><EqMock /></div>
    </div>
  );
}

function Strip({ n, c, lvl, d }: { n: string; c: string; lvl: number; d: number }) {
  const [v, setV] = useState(lvl);
  return (
    <div className="ul-strip">
      <b style={{ color: c }}>{n}</b>
      <Dial label="Pan" v={0.5} set={() => {}} size={34} fmt={() => "C"} />
      <div className="ul-fader">
        <div className="ul-meter"><i style={{ animationDuration: `${d}s` }} /></div>
        <div className="ul-rail" onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); setV(1 - (e.clientY - r.top) / r.height); }}>
          <span className="ul-cap-h" style={{ bottom: `${Math.max(0, Math.min(1, v)) * 100}%` }} />
        </div>
      </div>
      <div className="ul-ms"><button className="m">M</button><button className="s">S</button></div>
    </div>
  );
}
function Mixer() {
  return (
    <div className="ul-mixer">
      {TRACKS.map((t, i) => <Strip key={t.n} n={t.n.split(" ")[0]} c={t.c} lvl={0.6 + i * 0.05} d={0.7 + i * 0.23} />)}
      <Strip n="Master" c="var(--text)" lvl={0.75} d={0.9} />
    </div>
  );
}

function Sheet() {
  const [sw, setSw] = useState(true);
  const [chk, setChk] = useState(true);
  const [tab, setTab] = useState("vel");
  return (
    <div className="ul-sheet">
      <section>
        <h4>Buttons</h4>
        <div className="ul-row">
          <Btn kind="primary">Primary</Btn><Btn>Default</Btn><Btn kind="ghost">Ghost</Btn><Btn kind="danger">Delete</Btn><Btn disabled>Disabled</Btn><Btn on>Active</Btn><Btn kind="mini">Mini</Btn><Btn kind="round" aria-label="icon">⚙</Btn>
        </div>
      </section>
      <section>
        <h4>Inputs</h4>
        <div className="ul-row">
          <input type="text" defaultValue="Project name" aria-label="Text" /><input type="number" defaultValue={120} aria-label="Number" style={{ width: 70 }} />
          <select defaultValue="b"><option value="a">Bell</option><option value="b">Low shelf</option></select>
          <input type="range" defaultValue={60} aria-label="Slider" />
        </div>
      </section>
      <section>
        <h4>Toggles</h4>
        <div className="ul-row">
          <button className={`ul-switch${sw ? " on" : ""}`} role="switch" aria-checked={sw} onClick={() => setSw(!sw)}><i /></button>
          <label className="ul-check"><input type="checkbox" checked={chk} onChange={(e) => setChk(e.target.checked)} /><span /> Snap to grid</label>
          <div className="ul-tabs" role="tablist">{[["vel", "Velocity"], ["bend", "Bend"], ["tab", "Tab"], ["drums", "Drums"]].map(([id, l]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{l}</button>)}</div>
        </div>
      </section>
      <section>
        <h4>Feedback</h4>
        <div className="ul-row">
          <span className="ul-chip">drive</span><span className="ul-chip acc">Overdrive</span><span className="ul-chip warn">loading sounds…</span>
          <div className="ul-toast">Saved chain preset “Blues crunch”</div>
        </div>
      </section>
      <section className="wide">
        <h4>Dialog</h4>
        <div className="ul-modal">
          <header><b>Export video</b><button className="ul-x" aria-label="Close">✕</button></header>
          <p>Render the show-off view and the mix as an MP4 file.</p>
          <div className="ul-row"><label className="ul-field">Size <select><option>1080×1920</option></select></label><label className="ul-field">FPS <select><option>30</option><option>60</option></select></label></div>
          <footer><Btn kind="ghost">Cancel</Btn><Btn kind="primary">Export</Btn></footer>
        </div>
      </section>
    </div>
  );
}

function Scene({ part }: { part: "full" | "rig" }) {
  return (
    <div className="ul-scene">
      {part === "full" && (
        <>
          <header className="ul-appbar"><a className="ul-back" href="#" onClick={(e) => e.preventDefault()}>← Fifth Guitar</a><input type="text" defaultValue="Blues in E — draft 3" aria-label="Project name" /><span className="ul-spacer" /><Btn kind="ghost">Open</Btn><Btn kind="ghost">Save</Btn><Btn kind="ghost">Export</Btn></header>
          <Toolbar />
          <Arrange />
        </>
      )}
      <Rig />
      {part === "full" && (
        <>
          <Mixer />
          <Sheet />
        </>
      )}
    </div>
  );
}

export default function UiLab() {
  const [theme, setTheme] = useState<Id>("graphite");
  const [btn, setBtn] = useState("soft");
  const [radius, setRadius] = useState("med");
  const [dens, setDens] = useState("cozy");
  const [compare, setCompare] = useState(false);
  const [glow, setGlow] = useState(true);
  useEffect(() => {
    document.documentElement.style.background = "#000";
  }, []);
  const attrs = (t: Id) => ({ "data-theme": t, "data-btn": btn, "data-radius": radius, "data-density": dens, "data-glow": glow ? "on" : "off" });
  const cur = THEMES.find((t) => t.id === theme)!;

  return (
    <div className="ul-page">
      <header className="ul-switcher">
        <div className="ul-sw-title"><b>UI style lab</b><small>Development only · dark themes · everything below is mock data</small></div>
        <div className="ul-themes" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t.id} role="radio" aria-checked={theme === t.id} className={theme === t.id ? "on" : ""} onClick={() => setTheme(t.id)} title={t.blurb}>
              <span className="ul-sws">{t.sw.map((c) => <i key={c} style={{ background: c }} />)}</span>
              {t.name}
            </button>
          ))}
        </div>
        <div className="ul-opts">
          <label>Buttons <select value={btn} onChange={(e) => setBtn(e.target.value)}>{BTNS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Corners <select value={radius} onChange={(e) => setRadius(e.target.value)}>{RADII.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Density <select value={dens} onChange={(e) => setDens(e.target.value)}>{DENS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="chk"><input type="checkbox" checked={glow} onChange={(e) => setGlow(e.target.checked)} /> Glow</label>
          <label className="chk"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compare all (rig only)</label>
        </div>
      </header>

      {compare ? (
        <div className="ul-compare">
          {THEMES.map((t) => (
            <div key={t.id} className="ul-stage" {...attrs(t.id)}>
              <h3>{t.name}<small>{t.blurb}</small></h3>
              <Scene part="rig" />
            </div>
          ))}
        </div>
      ) : (
        <div className="ul-stage full" {...attrs(theme)}>
          <h3>{cur.name}<small>{cur.blurb}</small></h3>
          <Scene part="full" />
        </div>
      )}
    </div>
  );
}
