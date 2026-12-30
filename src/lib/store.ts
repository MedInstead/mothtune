import { create } from 'zustand';
import { bridge, call, on } from './api';
import { defaultPresentation, Presentation } from './meta';
import { invalidateTracks } from './tracks';

export type DisplayMode = 'grid' | 'hybrid' | 'list';
export interface SortKey {
  field: string;
  desc: boolean;
}

export type View =
  | { kind: 'folder'; path: string | null }
  /** `filter`/`text` pre-fill the search (e.g. "all tracks by this artist"). */
  | { kind: 'search'; text?: string; filter?: any; label?: string }
  | { kind: 'playlists' }
  | { kind: 'playlist'; id: number }
  | { kind: 'queue' }
  | { kind: 'history' }
  | { kind: 'stats' }
  | { kind: 'sound' }
  | { kind: 'settings'; section?: string; sub?: string }
  /** Library health now lives in Settings; kept so old links still work. */
  | { kind: 'health'; sub?: string };

export interface PlayerState {
  file_id: number | null;
  entry_id: number | null;
  origin: 'queue' | 'source' | null;
  position: number;
  duration: number;
  playing: boolean;
  paused: boolean;
  shuffle: boolean;
  repeat: 'off' | 'queue' | 'track';
  end: 'stop' | 'continue_source' | 'repeat_source';
  volume: number;
  muted: boolean;
  source_label: string;
  signal: any;
  ts: number;
}

export interface PlaybarControl {
  id: string;
  visible: boolean;
}

export interface VizSettings {
  enabled: boolean;
  style: 'bars' | 'mirror' | 'line';
  bars: number;
  inPlaybar: boolean;
  inSidebar: boolean;
  inNowPlaying: boolean;
  opacity: number; // 0..1
  peaks: boolean;
}

export interface UiSettings {
  /** One display mode for every page (library, playlists, search, history…). */
  displayMode: DisplayMode;
  /** Tracks per line in hybrid mode; 0 = as many as fit (see hybridMinWidth). */
  hybridColumns: number;
  hybridMinWidth: number;
  /** How leftover width in grid/hybrid rows is used. */
  gridSpacing: 'spread' | 'stretch';
  sorts: Record<string, SortKey[]>;
  presentation: Presentation;
  playbar: PlaybarControl[];
  ratingsEnabled: boolean;
  /** Blurred cover art behind the interface (off: gradient only). */
  artBackground: boolean;
  overlay: number; // 0..1 extra darkness over the artwork background
  blur: number; // px extra CSS blur on background
  accentFromArt: boolean;
  motion: boolean;
  /** Show the desktop through the window instead of the album art backdrop. */
  windowTransparent: boolean;
  /** Tint opacity (0..1) when the window is transparent. */
  windowOpacity: number;
  /** Ask the desktop compositor to blur what is behind the window. */
  windowBlur: boolean;
  /** Blur strength for glass panels (and supported compositors). */
  windowBlurStrength: number;
  rightWidth: number;
  sidebarWidth: number;
  gridSize: number;
  lyricsSize: number;
  backgroundMotion: boolean;
  viz: VizSettings;
  zoom: number;
  customAccent: string; // '' = default amber (used when artwork gives no accent)
  folderDoubleClick: 'play' | 'expand';
  showFolderCounts: boolean;
  lyricsAuto: { preferSynced: boolean; overwrite: boolean };
  clipboardCover: { maxSize: number; format: 'jpeg' | 'png' | 'keep' };
  playlistsSort: 'custom' | 'name' | 'created' | 'tracks' | 'duration';
  exportSource: string; // '' = this computer's name
  confirmDestructive: boolean;
}

export const ALL_CONTROLS: { id: string; label: string }[] = [
  { id: 'shuffle', label: 'Shuffle' },
  { id: 'prev', label: 'Previous' },
  { id: 'play', label: 'Play / pause' },
  { id: 'next', label: 'Next' },
  { id: 'repeat', label: 'Repeat mode' },
  { id: 'stop', label: 'Stop' },
  { id: 'elapsed', label: 'Elapsed time' },
  { id: 'seek', label: 'Seek bar' },
  { id: 'remaining', label: 'Remaining time' },
  { id: 'playnext', label: 'Play selection next' },
  { id: 'queue', label: 'Queue' },
  { id: 'lyrics', label: 'Lyrics' },
  { id: 'info', label: 'Track information' },
  { id: 'volume', label: 'Volume' },
  { id: 'output', label: 'Signal path' },
];

const defaultPlaybar: PlaybarControl[] = [
  { id: 'shuffle', visible: true },
  { id: 'prev', visible: true },
  { id: 'play', visible: true },
  { id: 'next', visible: true },
  { id: 'repeat', visible: true },
  { id: 'elapsed', visible: true },
  { id: 'seek', visible: true },
  { id: 'remaining', visible: true },
  { id: 'stop', visible: false },
  { id: 'playnext', visible: false },
  { id: 'output', visible: true },
  { id: 'lyrics', visible: true },
  { id: 'queue', visible: true },
  { id: 'info', visible: false },
  { id: 'volume', visible: true },
];

export const defaultViz: VizSettings = { enabled: true, style: 'bars', bars: 48, inPlaybar: true, inSidebar: false, inNowPlaying: true, opacity: 0.55, peaks: true };

export const defaultUi: UiSettings = {
  displayMode: 'list',
  hybridColumns: 3,
  hybridMinWidth: 320,
  gridSpacing: 'spread',
  sorts: {},
  presentation: defaultPresentation,
  playbar: defaultPlaybar,
  ratingsEnabled: true,
  artBackground: true,
  overlay: 0.5,
  blur: 30,
  accentFromArt: true,
  motion: true,
  windowTransparent: false,
  windowOpacity: 0.4,
  windowBlur: false,
  windowBlurStrength: 24,
  rightWidth: 340,
  sidebarWidth: 250,
  gridSize: 176,
  lyricsSize: 19,
  backgroundMotion: false,
  viz: defaultViz,
  zoom: 1,
  customAccent: '',
  folderDoubleClick: 'play',
  showFolderCounts: true,
  lyricsAuto: { preferSynced: true, overwrite: false },
  clipboardCover: { maxSize: 1500, format: 'jpeg' },
  playlistsSort: 'custom',
  exportSource: '',
  confirmDestructive: true,
};

export interface LyricsJob {
  job: number;
  done: number;
  total: number;
  found: number;
  skipped: number;
  notfound: number;
  failed: number;
  current?: string;
}

/** Writing UUIDs into files. */
export interface UuidJob {
  job: number;
  done: number;
  total: number;
  current?: string;
}

export interface Toast {
  id: number;
  text: string;
  kind?: 'info' | 'error' | 'ok';
  action?: { label: string; run: () => void };
  /** How often the same message came up while it was on screen. */
  count?: number;
}

export interface WindowEnv {
  platform: string;
  backend: 'x11' | 'wayland' | 'win32' | 'darwin' | 'other';
  blur: boolean;
  restartNeeded: boolean;
  blurUnavailable: boolean;
  canRestart: boolean;
}

interface Store {
  ready: boolean;
  fatal: string | null;
  info: any;
  config: any;
  ui: UiSettings;
  winEnv: WindowEnv | null;
  player: PlayerState | null;
  view: View;
  back: View[];
  forward: View[];
  libVersion: number;
  playlists: any[];
  scan: { phase: string; done: number; total: number } | null;
  toasts: Toast[];
  rightMode: 'info' | 'lyrics';
  rightOpen: boolean;
  queueOpen: boolean;
  selection: number[]; // last selection in the active track view (for "play next" control)
  accent: [number, number, number] | null;
  queueVersion: number;
  /** Running "find lyrics online" job for several tracks. */
  lyricsJob: LyricsJob | null;
  uuidJob: UuidJob | null;
  navigate: (v: View) => void;
  goBack: () => void;
  goForward: () => void;
  setUi: (patch: Partial<UiSettings>) => void;
  setConfig: (patch: Record<string, unknown>) => Promise<void>;
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
  refreshInfo: () => Promise<void>;
  refreshPlaylists: () => Promise<void>;
}

let toastId = 1;
const toastTimers = new Map<number, number>();
let uiSaveTimer: number | undefined;

export const useStore = create<Store>((set, get) => ({
  ready: false,
  fatal: null,
  info: null,
  config: null,
  ui: defaultUi,
  winEnv: null,
  player: null,
  view: { kind: 'folder', path: null },
  back: [],
  forward: [],
  libVersion: 0,
  playlists: [],
  scan: null,
  toasts: [],
  rightMode: 'info',
  rightOpen: true,
  queueOpen: false,
  selection: [],
  accent: null,
  queueVersion: 0,
  lyricsJob: null,
  uuidJob: null,
  navigate: (v) => {
    const cur = get().view;
    if (JSON.stringify(cur) === JSON.stringify(v)) return;
    set({ view: v, back: [...get().back.slice(-50), cur], forward: [] });
  },
  goBack: () => {
    const b = get().back;
    if (!b.length) return;
    set({ view: b[b.length - 1], back: b.slice(0, -1), forward: [get().view, ...get().forward] });
  },
  goForward: () => {
    const f = get().forward;
    if (!f.length) return;
    set({ view: f[0], forward: f.slice(1), back: [...get().back, get().view] });
  },
  setUi: (patch) => {
    const ui = { ...get().ui, ...patch };
    set({ ui });
    clearTimeout(uiSaveTimer);
    uiSaveTimer = window.setTimeout(() => call('ui.set', ui), 400);
  },
  setConfig: async (patch) => {
    const cfg = await call('config.set', patch);
    set({ config: cfg });
  },
  toast: (text, kind = 'info', action) => {
    // the same message again: keep one toast and count it, instead of piling up
    const same = get().toasts.find((t) => t.text === text && t.kind === kind);
    const id = same?.id ?? toastId++;
    if (same) set({ toasts: get().toasts.map((t) => (t.id === id ? { ...t, action, count: (t.count ?? 1) + 1 } : t)) });
    else set({ toasts: [...get().toasts, { id, text, kind, action }] });
    clearTimeout(toastTimers.get(id));
    toastTimers.set(id, window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 4000));
  },
  dismissToast: (id) => {
    clearTimeout(toastTimers.get(id));
    toastTimers.delete(id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
  refreshInfo: async () => {
    const info = await call('app.info');
    set({ info, config: info.config });
  },
  refreshPlaylists: async () => {
    set({ playlists: await call('playlists.list') });
  },
}));

function mergeUi(saved: any): UiSettings {
  const ui = { ...defaultUi, ...(saved || {}) };
  ui.presentation = { ...defaultPresentation, ...(saved?.presentation || {}) };
  ui.viz = { ...defaultViz, ...(saved?.viz || {}) };
  ui.lyricsAuto = { ...defaultUi.lyricsAuto, ...(saved?.lyricsAuto || {}) };
  ui.clipboardCover = { ...defaultUi.clipboardCover, ...(saved?.clipboardCover || {}) };
  // older versions remembered a display mode per page: keep the library's one
  if (!saved?.displayMode && saved?.displayModes) ui.displayMode = saved.displayModes['folder:*'] ?? saved.displayModes.folder ?? 'list';
  delete (ui as any).displayModes;
  // keep controls added in newer versions
  const known = new Set(ui.playbar.map((c: PlaybarControl) => c.id));
  for (const c of defaultPlaybar) if (!known.has(c.id)) ui.playbar.push(c);
  return ui;
}

export async function boot() {
  const s = useStore.getState();
  on('player.state', (p) => useStore.setState({ player: p }));
  on('library.changed', () => {
    invalidateTracks();
    useStore.setState((st) => ({ libVersion: st.libVersion + 1 }));
    clearTimeout(infoTimer);
    infoTimer = window.setTimeout(() => useStore.getState().refreshInfo(), 300);
  });
  on('tracks.changed', (d) => {
    invalidateTracks(d?.ids);
    useStore.setState((st) => ({ libVersion: st.libVersion + 1 }));
  });
  on('stats.play', (d) => {
    invalidateTracks([d.file_id]);
    useStore.setState((st) => ({ libVersion: st.libVersion + 1 }));
  });
  on('queue.changed', () => useStore.setState((st) => ({ queueVersion: st.queueVersion + 1 })));
  on('playlists.changed', () => {
    useStore.getState().refreshPlaylists();
    useStore.setState((st) => ({ libVersion: st.libVersion + 1 }));
  });
  on('config.changed', (c) => useStore.setState({ config: c }));
  on('scan.progress', (d) => {
    useStore.setState({ scan: d.phase === 'done' ? null : d });
    if (d.phase === 'done' && d.report && (d.report.added || d.report.moved || d.report.missing)) {
      const r = d.report;
      const parts = [];
      if (r.added) parts.push(`${r.added} added`);
      if (r.moved) parts.push(`${r.moved} moved`);
      if (r.updated) parts.push(`${r.updated} updated`);
      if (r.missing) parts.push(`${r.missing} missing`);
      useStore.getState().toast('Library: ' + parts.join(', '));
    }
  });
  on('lyrics.progress', (d) => useStore.setState({ lyricsJob: d }));
  on('lyrics.done', (d) => {
    useStore.setState({ lyricsJob: null });
    const parts = [`${d.found} added`];
    if (d.skipped) parts.push(`${d.skipped} already had lyrics`);
    if (d.notfound) parts.push(`${d.notfound} not found`);
    if (d.failed) parts.push(`${d.failed} failed`);
    const msg = `Lyrics: ${parts.join(', ')}`;
    useStore.getState().toast(msg, d.failed && !d.found ? 'error' : 'ok', d.errors?.length ? { label: 'Details', run: () => alertErrors('Lyrics', d.errors) } : undefined);
  });
  on('uuid.progress', (d) => useStore.setState({ uuidJob: d }));
  on('uuid.done', (d) => {
    finishedUuidJobs.add(d.job);
    useStore.setState({ uuidJob: null });
    const parts = [`${d.written.toLocaleString()} written`];
    if (d.skipped) parts.push(`${d.skipped.toLocaleString()} skipped (changed meanwhile)`);
    if (d.failed) parts.push(`${d.failed.toLocaleString()} failed, those files are unchanged`);
    const msg = `UUIDs${d.stopped ? ' (stopped)' : ''}: ${parts.join(', ')}`;
    const action = d.failed
      ? { label: 'Details', run: () => alertErrors('UUIDs', [...d.errors, ...(d.replaced ? ['', `Replaced text was saved in ${d.replaced}`] : [])]) }
      : d.replaced
        ? { label: 'Show old text', run: () => bridge.reveal(d.replaced) }
        : undefined;
    useStore.getState().toast(msg, d.failed ? 'error' : 'ok', action);
  });
  on('player.error', (d) => s.toast(d.message + (d.path ? ` — ${d.path}` : ''), 'error'));
  on('library.warning', (d) => s.toast(d.message, 'error'));
  on('fatal', (d) => useStore.setState({ fatal: d.message }));
  on('engine.restarting', () => s.toast('The audio engine stopped unexpectedly and is restarting…', 'error'));
  on('ready', () => init());
  await init();
}

let infoTimer: number | undefined;

/** UUID jobs that ended; a very short one can end before its start is reported. */
export const finishedUuidJobs = new Set<number>();

// set by components/ui (avoids an import cycle)
export let alertErrors: (title: string, lines: string[]) => void = () => {};
export function setAlertErrors(f: typeof alertErrors) {
  alertErrors = f;
}

async function init() {
  for (let i = 0; i < 50; i++) {
    try {
      await call('app.ping');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  try {
    const [info, ui, player, playlists] = await Promise.all([call('app.info'), call('ui.get'), call('player.state'), call('playlists.list')]);
    useStore.setState({ info, config: info.config, ui: mergeUi(ui), player, playlists, ready: true });
  } catch (e: any) {
    useStore.setState({ fatal: String(e?.message || e) });
  }
}

export function sectionKey(v: View): string {
  switch (v.kind) {
    case 'folder':
      return 'folder:' + (v.path ?? '*');
    case 'playlist':
      return 'playlist:' + v.id;
    default:
      return v.kind;
  }
}

/** Per-section setting lookup with inheritance (folder -> parent folders -> section kind). */
export function lookupSection<T>(map: Record<string, T>, v: View, fallback: T): T {
  const key = sectionKey(v);
  if (map[key] !== undefined) return map[key];
  if (v.kind === 'folder' && v.path) {
    let p = v.path;
    for (;;) {
      const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
      if (i <= 0) break;
      p = p.slice(0, i);
      if (map['folder:' + p] !== undefined) return map['folder:' + p];
    }
  }
  if (map[v.kind] !== undefined) return map[v.kind];
  return fallback;
}
