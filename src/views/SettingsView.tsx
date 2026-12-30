import { useEffect, useState } from 'react';
import { bridge, call, on } from '../lib/api';
import type { BrowserCacheInfo } from '../lib/api';
import { fmtDate, fmtSize, plural } from '../lib/format';
import { ALL_CONTROLS, defaultUi, useStore } from '../lib/store';
import { Area, defaultPresentation, DISPLAY_FIELDS, fieldLabel, fieldText, FieldStyle, Presentation, styleFor } from '../lib/meta';
import { fetchTracks, Track } from '../lib/tracks';
import { Icon } from '../components/Icon';
import { confirmDialog, prompt, Segmented, Slider, Toggle, pressable } from '../components/ui';
import { addFolders } from '../components/Sidebar';
import { showExport, showImport } from './StatsView';
import { controlLabel } from '../components/PlayBar';
import { LibraryView } from './LibraryView';
import { resetPlayCounts } from '../lib/actions';
import { addUuids } from '../lib/uuids';
import { Spectrum } from '../components/Spectrum';

const SECTIONS = [
  { id: 'library', label: 'Library', icon: 'folder' },
  { id: 'health', label: 'Library health', icon: 'alert' },
  { id: 'identity', label: 'Track identity', icon: 'tag' },
  { id: 'playback', label: 'Playback', icon: 'play' },
  { id: 'display', label: 'Views & layout', icon: 'grid' },
  { id: 'appearance', label: 'Appearance', icon: 'image' },
  { id: 'visualizer', label: 'Spectrum', icon: 'waves' },
  { id: 'lyrics', label: 'Lyrics & covers', icon: 'lyrics' },
  { id: 'metadata', label: 'Metadata display', icon: 'list' },
  { id: 'playbar', label: 'Playback bar', icon: 'sliders' },
  { id: 'stats', label: 'Play counts & sync', icon: 'chart' },
  { id: 'backup', label: 'Backup & moving', icon: 'save' },
  { id: 'storage', label: 'Storage & cache', icon: 'database' },
  { id: 'shortcuts', label: 'Keyboard & mouse', icon: 'dots' },
  { id: 'about', label: 'About', icon: 'info' },
];

export function SettingsView({ section, sub }: { section?: string; sub?: string }) {
  const [sec, setSec] = useState(section || 'library');
  const info = useStore((s) => s.info);
  const health = info?.counts ? info.counts.missing + info.counts.offline + info.counts.unreadable + info.counts.conflicts : 0;
  useEffect(() => {
    if (section) setSec(section);
  }, [section, sub]);
  return (
    <div className="page settings-page">
      <div className="settings-nav">
        <h1>Settings</h1>
        {SECTIONS.map((s) => (
          <div key={s.id} className={'nav-item' + (sec === s.id ? ' active' : '')} role="link" aria-current={sec === s.id ? 'page' : undefined} onClick={() => setSec(s.id)} {...pressable(() => setSec(s.id))}>
            <Icon name={s.icon} size={16} />
            <span>{s.label}</span>
            {s.id === 'health' && health > 0 && <span className="badge">{health}</span>}
          </div>
        ))}
        <p className="muted small" style={{ marginTop: 16 }}>
          Sound settings (EQ, ReplayGain, crossfade, effects) are on the <a onClick={() => useStore.getState().navigate({ kind: 'sound' })}>Sound</a> page.
        </p>
      </div>
      <div className={'settings-body' + (sec === 'health' ? ' wide' : '')}>
        {sec === 'library' && <LibrarySettings />}
        {sec === 'health' && <HealthSettings sub={sub} />}
        {sec === 'display' && <DisplaySettings />}
        {sec === 'visualizer' && <VizSettingsPage />}
        {sec === 'lyrics' && <LyricsSettings />}
        {sec === 'shortcuts' && <Shortcuts />}
        {sec === 'identity' && <IdentitySettings />}
        {sec === 'playback' && <PlaybackSettings />}
        {sec === 'appearance' && <AppearanceSettings />}
        {sec === 'metadata' && <MetadataSettings />}
        {sec === 'playbar' && <PlaybarSettings />}
        {sec === 'stats' && <StatsSettings />}
        {sec === 'backup' && <BackupSettings />}
        {sec === 'storage' && <StorageSettings />}
        {sec === 'about' && <About />}
      </div>
    </div>
  );
}

function LibrarySettings() {
  const info = useStore((s) => s.info);
  const cfg = useStore((s) => s.config);
  const setConfig = useStore((s) => s.setConfig);
  return (
    <>
      <h2>Monitored folders</h2>
      <p className="muted">
        Folders are scanned recursively and watched for changes. Files are never renamed, moved or modified by scanning. Removing a folder keeps all
        ratings and play history.
      </p>
      <div className="roots">
        {info?.roots?.map((r: any) => (
          <div key={r.id} className="root-row">
            <Icon name="folder" />
            <div className="grow">
              <div>{r.path}</div>
              <small className={r.online ? 'muted' : 'warn'}>{r.online ? 'Online' : 'Not available (offline)'}</small>
            </div>
            <button className="btn small ghost" onClick={() => bridge.reveal(r.path)}>
              Open
            </button>
            <button className="btn small ghost" onClick={async () => {
              if (await confirmDialog('Stop monitoring', `Stop monitoring ${r.path}?\n\nIts tracks will be marked offline (ratings, plays and playlists are kept). Add the folder again later to bring them back.`, 'Stop monitoring', true)) {
                await call('library.removeRoot', { id: r.id });
                useStore.getState().refreshInfo();
              }
            }}>
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="row gap">
        <button className="btn primary" onClick={addFolders}>
          <Icon name="plus" size={15} /> Add folder
        </button>
        <button className="btn ghost" onClick={() => call('library.rescan')}>
          <Icon name="refresh" size={15} /> Rescan now
        </button>
      </div>
      <h2>Scanning</h2>
      <div className="settings-grid">
        <label className="row">
          <span>Periodic full check</span>
          <select value={cfg.rescan_interval_min} onChange={(e) => setConfig({ rescan_interval_min: Number(e.target.value) })}>
            <option value={0}>Off (rely on live monitoring)</option>
            <option value={15}>Every 15 minutes</option>
            <option value={60}>Every hour</option>
            <option value={360}>Every 6 hours</option>
          </select>
        </label>
        <p className="muted small">Useful for network shares, where the operating system does not report changes.</p>
        <Toggle value={cfg.folder_art_fallback} onChange={(v) => setConfig({ folder_art_fallback: v })} label="Use folder images as artwork" hint="Shows cover.jpg / folder.jpg when a file has no embedded artwork. Display only; files are not changed." />
      </div>
    </>
  );
}

/** What is worth knowing about the tags offered for UUIDs. */
const UUID_TAGS: Record<string, string> = {
  UUID: 'Made for this. Other players ignore it.',
  ALBUM: 'Other players show it as the album name.',
  MUSICBRAINZ_TRACKID: 'Filled in by MusicBrainz Picard. Best left to it.',
  COMMENT: 'Other players show it as the comment.',
  GROUPING: 'Rarely used by other players.',
  DESCRIPTION: 'Rarely used by other players.',
};

interface TagUse {
  tag: string;
  uuid: number;
  distinct: number;
  other: number;
  empty: number;
}

function IdentitySettings() {
  const cfg = useStore((s) => s.config);
  const setConfig = useStore((s) => s.setConfig);
  const counts = useStore((s) => s.info?.counts);
  const libVersion = useStore((s) => s.libVersion);
  const busy = useStore((s) => !!s.uuidJob);
  const navigate = useStore((s) => s.navigate);
  const [use, setUse] = useState<{ total: number; tags: TagUse[] } | null>(null);
  const current = cfg.uuid_tag.trim().toUpperCase();
  useEffect(() => {
    let live = true;
    call('uuid.tags').then((r) => live && setUse(r), () => {});
    return () => {
      live = false;
    };
  }, [current, libVersion]);

  const now = use?.tags.find((t) => t.tag === current);
  // only advise a change while the chosen tag is not really in use
  const settled = !use || !now || now.uuid * 2 >= use.total;
  const filled = use?.tags.filter((t) => t.uuid * 2 >= use.total && t.distinct >= t.uuid * 0.95).sort((a, b) => b.uuid - a.uuid)[0];
  const advised = settled || !use?.total ? null : (filled?.tag ?? 'UUID');

  const choose = async (tag: string) => {
    if (!tag || tag === current) return;
    const has = use?.tags.find((t) => t.tag === tag)?.uuid;
    const next =
      has === undefined
        ? ''
        : has
          ? `\n\n${plural(has, 'track')} already ${has === 1 ? 'has' : 'have'} a UUID there.`
          : '\n\nNo track has a UUID there yet. Afterwards you can copy the ones you have now, or add new ones, on this page.';
    const ok = await confirmDialog(
      'Change the UUID tag',
      `Recognise tracks by the tag ${tag} from now on?${next}\n\nNo file is changed. Ratings and play counts that belong to the UUIDs in ${current} are kept, but only shown again once the tracks have the same UUIDs in the new tag, or when you switch back.\n\nUse the same tag on all your devices.`,
      'Change',
    );
    if (ok) setConfig({ uuid_tag: tag });
  };
  const missing = counts?.no_uuid ?? 0;
  const shared = counts?.conflicts ?? 0;

  return (
    <>
      <h2>Track identity (UUID)</h2>
      <p className="muted">
        A UUID is a unique code saved inside a music file. Mothtune recognises the track by it, so ratings, play counts and playlists stay with the song when
        the file is renamed, moved or used on another device. Tracks without one work too, but their data stays on this computer.
      </p>
      <div className="kpis small">
        <div className="kpi">
          <b>{((counts?.total ?? 0) - missing).toLocaleString()}</b>
          <span>Tracks with a UUID</span>
        </div>
        <div className="kpi">
          <b>{missing.toLocaleString()}</b>
          <span>Without UUID</span>
        </div>
        <div className="kpi">
          <b>{shared.toLocaleString()}</b>
          <span>Shared UUIDs</span>
        </div>
      </div>
      {(missing > 0 || shared > 0) && (
        <div className="btn-row">
          {missing > 0 && (
            <button className="btn primary" disabled={busy} onClick={() => addUuids(null)}>
              Add UUIDs to {plural(missing, 'track')}…
            </button>
          )}
          {missing > 0 && (
            <button className="btn ghost" onClick={() => navigate({ kind: 'settings', section: 'health', sub: 'no_uuid' })}>
              Show these tracks
            </button>
          )}
          {shared > 0 && (
            <button className="btn ghost" onClick={() => navigate({ kind: 'settings', section: 'health', sub: 'conflicts' })}>
              Review shared UUIDs
            </button>
          )}
        </div>
      )}

      <h2>UUID tag</h2>
      <p className="muted">The tag that holds the UUID in your files. Choose the same one on all your devices.</p>
      <div className="uuid-tags" role="radiogroup" aria-label="UUID tag">
        {use?.tags.map((t) => (
          <button key={t.tag} className={'uuid-tag' + (t.tag === current ? ' on' : '')} role="radio" aria-checked={t.tag === current} disabled={busy} onClick={() => choose(t.tag)}>
            <span className="uuid-radio" />
            <span className="grow">
              <span className="uuid-tag-name">
                {t.tag}
                {t.tag === current && <em>In use</em>}
                {t.tag === advised && <em className="advised">Recommended</em>}
              </span>
              <small>{UUID_TAGS[t.tag] ?? 'Chosen by you.'}</small>
            </span>
            <small className="uuid-tag-use">
              {t.uuid ? plural(t.uuid, 'UUID') : 'No UUIDs'}
              {t.other > 0 && <span>{t.other.toLocaleString()} with other text</span>}
            </small>
          </button>
        ))}
      </div>
      <button
        className="btn ghost"
        onClick={async () => {
          const t = await prompt('Another tag', 'Name of the tag', '', 'Continue');
          if (t) choose(t.trim().toUpperCase());
        }}
      >
        Another tag…
      </button>
      <div className="settings-grid" style={{ marginTop: 14 }}>
        <Toggle
          value={cfg.uuid_strict}
          onChange={(v) => setConfig({ uuid_strict: v })}
          label="Only accept real UUIDs"
          hint="Other text in the tag, such as a normal album name, is ignored. Keep this on unless you use codes of your own."
        />
      </div>
    </>
  );
}

function PlaybackSettings() {
  const cfg = useStore((s) => s.config);
  const setConfig = useStore((s) => s.setConfig);
  const info = useStore((s) => s.info);
  const [thr, setThr] = useState(cfg.playcount_threshold);
  return (
    <>
      <h2>Play counting</h2>
      <div className="settings-grid">
        <Slider
          label="Count a play after hearing"
          min={0.05}
          max={1}
          step={0.05}
          value={thr}
          onChange={setThr}
          onCommit={(v) => setConfig({ playcount_threshold: v })}
          format={(v) => Math.round(v * 100) + '% of the track'}
        />
        <p className="muted small">
          Only time actually heard counts: seeking doesn't, pausing stops the clock, and the time adds up across pauses and seeks. A play is counted once per
          listen, on the date the threshold is reached.
        </p>
      </div>
      <h2>Output</h2>
      <div className="settings-grid">
        <label className="row">
          <span>Output device</span>
          <select value={cfg.output_device} onChange={(e) => setConfig({ output_device: e.target.value })}>
            <option value="">System default</option>
            {(info?.devices || []).map((d: string) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <p className="muted small">
          Output uses the operating system's shared mode (WASAPI on Windows, PipeWire/PulseAudio/ALSA on Linux) at the device's rate, with 32-bit float
          processing. Exclusive/bit-perfect output is not available in this version. See the signal-path button in the playback bar.
        </p>
      </div>
      <h2>Queue</h2>
      <p className="muted">Shuffle, repeat and what happens when the queue ends are set on the Queue page (and remembered).</p>
    </>
  );
}

function AppearanceSettings() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const winEnv = useStore((s) => s.winEnv);
  const artOn = ui.artBackground !== false;
  const transparent = !!ui.windowTransparent;
  const blurOn = !!ui.windowBlur;
  const blurHint =
    winEnv?.platform === 'win32'
      ? 'Blur the desktop visible through the window (Windows acrylic). Needs Windows 11 22H2 or later.'
      : winEnv?.platform === 'darwin'
        ? 'Blur the desktop visible through the window (macOS vibrancy).'
        : 'Blur the desktop visible through the window. On KDE Wayland this uses X11 compatibility mode.';
  return (
    <>
      <h2>Background</h2>
      <div className="settings-grid">
        <Toggle value={artOn} onChange={(v) => setUi({ artBackground: v })} label="Album art background" hint="Blurred cover of the playing track behind the interface." />
        {artOn && !transparent && (
          <>
            <Slider label="Darkness" min={0} max={1} step={0.05} value={ui.overlay} onChange={(v) => setUi({ overlay: v })} format={(v) => Math.round(v * 100) + '%'} />
            <Slider label="Extra blur" min={0} max={80} step={2} value={ui.blur} onChange={(v) => setUi({ blur: v })} format={(v) => v + ' px'} />
            <Toggle value={ui.backgroundMotion} onChange={(v) => setUi({ backgroundMotion: v })} label="Slow background drift" hint="A very slow movement of the artwork background." />
          </>
        )}
        <Toggle
          value={transparent}
          onChange={(v) => setUi({ windowTransparent: v })}
          label="Transparent window"
          hint="Show the desktop behind the window instead of the album art background."
        />
        {transparent && (
          <>
            <Slider
              label="Background opacity"
              min={0}
              max={1}
              step={0.01}
              value={ui.windowOpacity ?? 0.4}
              onChange={(v) => setUi({ windowOpacity: v })}
              format={(v) => Math.round(v * 100) + '%'}
            />
            <Toggle
              value={blurOn}
              onChange={(v) => setUi({ windowBlur: v })}
              label="Blur behind window"
              hint={blurHint}
            />
            {blurOn && (
              <>
                <Slider
                  label="Blur strength"
                  min={0}
                  max={80}
                  step={1}
                  value={ui.windowBlurStrength ?? 24}
                  onChange={(v) => setUi({ windowBlurStrength: v })}
                  format={(v) => v + ' px'}
                />
                {winEnv?.restartNeeded && (
                  <div className="row gap" style={{ alignItems: 'center' }}>
                    <span className="muted small">Restart Mothtune to turn on blur behind.</span>
                    <button className="btn small primary" onClick={() => bridge.win('restart')}>
                      Restart now
                    </button>
                  </div>
                )}
                {winEnv?.blurUnavailable && (
                  <p className="muted small">
                    {winEnv.platform === 'win32'
                      ? 'Blur behind needs Windows 11 22H2 or later. On older versions the window stays transparent without the acrylic effect.'
                      : winEnv.platform === 'darwin'
                        ? 'Blur behind is not available in this macOS version.'
                        : 'Blur behind is not available in this desktop session. It needs a compositor that supports window blur (KDE Plasma on X11/XWayland).'}
                  </p>
                )}
              </>
            )}
          </>
        )}
        <Toggle value={ui.motion} onChange={(v) => setUi({ motion: v })} label="Animations" />
      </div>
      <h2>Accent colour</h2>
      <div className="settings-grid">
        <Toggle value={ui.accentFromArt} onChange={(v) => setUi({ accentFromArt: v })} label="Accent colour from artwork" />
        <label className="row">
          <span>Colour when artwork gives none{ui.accentFromArt ? '' : ' (always used)'}</span>
          <span className="accent-pick">
            {['', '#e8a33d', '#e0565b', '#d65db1', '#8f6ae0', '#4f8de8', '#2bb5a0', '#6cbf4a'].map((c) => (
              <button
                key={c || 'default'}
                className={'swatch' + (ui.customAccent === c ? ' on' : '')}
                style={{ background: c || 'linear-gradient(135deg, #e8a33d, #b8752a)' }}
                title={c ? c : 'Default (amber)'}
                onClick={() => setUi({ customAccent: c })}
              />
            ))}
            <input type="color" value={ui.customAccent || '#e8a33d'} onChange={(e) => setUi({ customAccent: e.target.value })} title="Custom colour" />
          </span>
        </label>
      </div>
      <h2>Interface</h2>
      <div className="settings-grid">
        <Slider label="Interface zoom" min={0.7} max={1.6} step={0.05} value={ui.zoom} onChange={(v) => setUi({ zoom: v })} format={(v) => Math.round(v * 100) + '%  (Ctrl + / − / 0)'} />
        <Slider label="Lyrics text size" min={13} max={32} step={1} value={ui.lyricsSize} onChange={(v) => setUi({ lyricsSize: v })} format={(v) => v + ' px'} />
        <Toggle value={ui.ratingsEnabled} onChange={(v) => setUi({ ratingsEnabled: v })} label="Ratings" hint="Hiding ratings keeps all existing ratings." />
      </div>
      <button
        className="btn ghost"
        onClick={() =>
          setUi({
            artBackground: defaultUi.artBackground,
            overlay: defaultUi.overlay,
            blur: defaultUi.blur,
            accentFromArt: defaultUi.accentFromArt,
            backgroundMotion: defaultUi.backgroundMotion,
            windowTransparent: defaultUi.windowTransparent,
            windowOpacity: defaultUi.windowOpacity,
            windowBlur: defaultUi.windowBlur,
            windowBlurStrength: defaultUi.windowBlurStrength,
            motion: defaultUi.motion,
            customAccent: defaultUi.customAccent,
            zoom: defaultUi.zoom,
            lyricsSize: defaultUi.lyricsSize,
          })
        }
      >
        Reset appearance
      </button>
    </>
  );
}

const AREAS: { value: Area; label: string }[] = [
  { value: 'grid', label: 'Grid' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'list', label: 'List' },
  { value: 'sidebar', label: 'Right sidebar' },
];

function MetadataSettings() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const p = ui.presentation;
  const player = useStore((s) => s.player);
  const [area, setArea] = useState<Area>('hybrid');
  const [field, setField] = useState('title');
  const [scope, setScope] = useState<'all' | 'area'>('all');
  const [sample, setSample] = useState<Track | null>(null);
  useEffect(() => {
    (async () => {
      const id = player?.file_id ?? (await call('library.query', { scope: { kind: 'all' }, limit: 1 }))[0];
      if (id) setSample((await fetchTracks([id]))[0]);
    })();
  }, []);
  const setP = (patch: Partial<Presentation>) => setUi({ presentation: { ...p, ...patch } });
  const lines: string[][] = area === 'list' ? [p.list.map((c) => c.field)] : (p as any)[area];
  const setLines = (ls: string[][]) => {
    if (area === 'list') setP({ list: ls[0].map((f) => p.list.find((c) => c.field === f) ?? { field: f, width: 120 }) });
    else setP({ [area]: ls } as any);
  };
  const style: FieldStyle = scope === 'all' ? p.styles[field] || {} : p.areaStyles[area]?.[field] || {};
  const setStyle = (patch: Partial<FieldStyle>) => {
    const next = { ...style, ...patch };
    if (scope === 'all') setP({ styles: { ...p.styles, [field]: next } });
    else setP({ areaStyles: { ...p.areaStyles, [area]: { ...(p.areaStyles[area] || {}), [field]: next } } });
  };
  const [custom, setCustom] = useState('');

  return (
    <>
      <h2>Metadata display</h2>
      <p className="muted">Choose which fields appear where, and how they look. All views use the same rendering, so changes apply everywhere at once.</p>
      <Segmented value={area} options={AREAS} onChange={setArea} />
      <div className="meta-editor">
        <div>
          <h3>{area === 'list' ? 'Columns' : 'Lines'}</h3>
          {lines.map((line, li) => (
            <div key={li} className="meta-line-edit">
              {line.map((f, fi) => (
                <span key={fi} className={'chip' + (field === f ? ' on' : '')} onClick={() => setField(f)}>
                  {fi > 0 && (
                    <button className="icon-btn tiny" title="Move left" onClick={(e) => { e.stopPropagation(); const l = [...line]; [l[fi - 1], l[fi]] = [l[fi], l[fi - 1]]; setLines(lines.map((x, k) => (k === li ? l : x))); }}>
                      <Icon name="chevLeft" size={11} />
                    </button>
                  )}
                  {fieldLabel(f)}
                  <button className="icon-btn tiny" title="Remove" onClick={(e) => { e.stopPropagation(); setLines(lines.map((x, k) => (k === li ? x.filter((_, j) => j !== fi) : x))); }}>
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ))}
              <select value="" onChange={(e) => e.target.value && setLines(lines.map((x, k) => (k === li ? [...x, e.target.value] : x)))}>
                <option value="">+ field</option>
                {DISPLAY_FIELDS.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.label}
                  </option>
                ))}
              </select>
              {area !== 'list' && (
                <button className="icon-btn small" title="Remove line" onClick={() => setLines(lines.filter((_, k) => k !== li))}>
                  <Icon name="x" size={13} />
                </button>
              )}
            </div>
          ))}
          {area !== 'list' && (
            <button className="btn small ghost" onClick={() => setLines([...lines, []])}>
              <Icon name="plus" size={13} /> Line
            </button>
          )}
          <div className="row gap" style={{ marginTop: 8 }}>
            <input placeholder="Custom tag, e.g. MOOD" value={custom} onChange={(e) => setCustom(e.target.value.toUpperCase())} style={{ width: 180 }} />
            <button className="btn small ghost" disabled={!custom} onClick={() => {
              const ls = lines.length ? lines : [[]];
              setLines(ls.map((x, k) => (k === ls.length - 1 ? [...x, 'tag:' + custom] : x)));
              setCustom('');
            }}>
              Add tag field
            </button>
          </div>
          {area === 'sidebar' && (
            <>
              <h3>Details list</h3>
              <div className="meta-line-edit">
                {p.sidebarDetails.map((f, i) => (
                  <span key={i} className={'chip' + (field === f ? ' on' : '')} onClick={() => setField(f)}>
                    {fieldLabel(f)}
                    <button className="icon-btn tiny" onClick={(e) => { e.stopPropagation(); setP({ sidebarDetails: p.sidebarDetails.filter((_, k) => k !== i) }); }}>
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ))}
                <select value="" onChange={(e) => e.target.value && setP({ sidebarDetails: [...p.sidebarDetails, e.target.value] })}>
                  <option value="">+ field</option>
                  {DISPLAY_FIELDS.map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          <label className="row" style={{ marginTop: 10 }}>
            <span>Separator</span>
            <input value={p.separator} onChange={(e) => setP({ separator: e.target.value })} style={{ width: 70 }} />
          </label>
        </div>
        <div>
          <h3>Style: {fieldLabel(field)}</h3>
          <Segmented value={scope} options={[{ value: 'all', label: 'Everywhere' }, { value: 'area', label: `Only in ${AREAS.find((a) => a.value === area)?.label}` }]} onChange={setScope} />
          <div className="settings-grid">
            <label className="row">
              <span>Colour</span>
              <input type="color" value={style.color || '#ffffff'} onChange={(e) => setStyle({ color: e.target.value })} />
              <button className="btn small ghost" onClick={() => setStyle({ color: undefined })}>
                Default
              </button>
            </label>
            <label className="row">
              <span>Weight</span>
              <Segmented value={String(style.weight || 400)} options={[{ value: '400', label: 'Regular' }, { value: '600', label: 'Semi-bold' }, { value: '800', label: 'Bold' }]} onChange={(v) => setStyle({ weight: Number(v) })} />
            </label>
            <Slider label="Size" min={0.7} max={1.8} step={0.05} value={style.size || 1} onChange={(v) => setStyle({ size: v })} format={(v) => Math.round(v * 100) + '%'} />
            <Slider label="Emphasis" min={0.3} max={1} step={0.05} value={style.opacity ?? 1} onChange={(v) => setStyle({ opacity: v })} format={(v) => Math.round(v * 100) + '%'} />
            <Toggle value={!!style.italic} onChange={(v) => setStyle({ italic: v })} label="Italic" />
            <Toggle value={!!style.upper} onChange={(v) => setStyle({ upper: v })} label="Small caps (uppercase)" />
          </div>
          <h3>Preview</h3>
          <div className={'meta-preview area-' + area}>
            {sample ? (
              (area === 'list' ? [p.list.map((c) => c.field)] : lines).map((line, i) => (
                <div key={i}>
                  {line.map((f, j) => (
                    <span key={j}>
                      {j > 0 && <span className="meta-sep">{area === 'list' ? '  |  ' : p.separator}</span>}
                      <span style={styleFor(p, area, f)}>{fieldText(sample, f) || `‹${fieldLabel(f)}›`}</span>
                    </span>
                  ))}
                </div>
              ))
            ) : (
              <p className="muted">Add music to see a preview.</p>
            )}
          </div>
          <button className="btn small ghost" onClick={() => setUi({ presentation: defaultPresentation })}>
            Reset all metadata display settings
          </button>
        </div>
      </div>
    </>
  );
}

function PlaybarSettings() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const [drag, setDrag] = useState<number | null>(null);
  const list = ui.playbar;
  const move = (from: number, to: number) => {
    const l = [...list];
    const [x] = l.splice(from, 1);
    l.splice(to, 0, x);
    setUi({ playbar: l });
  };
  return (
    <>
      <h2>Playback bar</h2>
      <p className="muted">Show, hide and drag controls into the order you like. You can also right-click the playback bar.</p>
      <div className="pb-edit">
        {list.map((c, i) => (
          <div
            key={c.id}
            className={'pb-edit-row' + (drag === i ? ' dragging' : '')}
            draggable
            onDragStart={() => setDrag(i)}
            onDragOver={(e) => {
              e.preventDefault();
              if (drag != null && drag !== i) {
                move(drag, i);
                setDrag(i);
              }
            }}
            onDragEnd={() => setDrag(null)}
          >
            <Icon name="drag" size={14} />
            <span className="grow">{controlLabel(c.id)}</span>
            <button className="icon-btn small" disabled={i === 0} title="Move up" onClick={() => move(i, i - 1)}>
              <Icon name="up" size={13} />
            </button>
            <button className="icon-btn small" disabled={i === list.length - 1} title="Move down" onClick={() => move(i, i + 1)}>
              <Icon name="down" size={13} />
            </button>
            <Toggle value={c.visible} onChange={(v) => setUi({ playbar: list.map((x) => (x.id === c.id ? { ...x, visible: v } : x)) })} />
          </div>
        ))}
      </div>
      <button className="btn ghost" onClick={() => setUi({ playbar: defaultUi.playbar })}>
        Reset to default
      </button>
      <p className="muted small">Available: {ALL_CONTROLS.map((c) => c.label).join(', ')}.</p>
    </>
  );
}

interface SyncStatus {
  device: { id: string; name: string };
  last: { at: number; report: { devices: string[]; warnings: string[] } } | null;
  auto: boolean;
  configured: boolean;
  signed_in: boolean;
  signing_in: boolean;
  running: boolean;
  error: string | null;
}

function CloudSync() {
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    const load = () =>
      call<SyncStatus>('sync.status')
        .then((s) => {
          if (!alive) return;
          setSt((old) => {
            if (old?.device.name !== s.device.name) setName(s.device.name);
            return s;
          });
        })
        .catch((e) => alive && setErr(String(e.message || e)));
    load();
    const off = on('sync.changed', load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  if (!st) return null;
  const run = (method: string, params?: unknown) => {
    setErr('');
    return call(method, params).catch((e) => setErr(String(e.message || e)));
  };
  const connect = async () => {
    const r = await run('sync.signIn');
    if (r?.url) window.open(r.url); // the main process hands it to the system browser
  };
  const chooseClient = async () => {
    const [path] = await bridge.dialog('open', { title: 'Google client file', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (path) await run('sync.setClient', { path });
  };
  const rename = () => {
    if (name.trim() && name.trim() !== st.device.name) run('sync.rename', { name });
    else setName(st.device.name);
  };
  const others = st.last?.report.devices || [];
  const warnings = st.last?.report.warnings || [];
  const problem = err || st.error;
  return (
    <>
      <h2>Cloud sync</h2>
      <p className="muted">
        Keeps play counts, ratings and playlists the same on all your devices through your own Google Drive. Mothtune can only see its own hidden folder
        there, nothing else. Sign in with the same account on every device.
      </p>
      {!st.configured ? (
        <>
          <p className="muted">This copy of Mothtune has no Google registration yet. Add the “Desktop app” client file from the Google Cloud console.</p>
          <button className="btn primary" onClick={chooseClient}>
            Choose client file…
          </button>
        </>
      ) : st.signing_in ? (
        <>
          <p>Finish signing in in your browser.</p>
          <button className="btn ghost" onClick={() => run('sync.cancelSignIn')}>
            Cancel
          </button>
        </>
      ) : !st.signed_in ? (
        <button className="btn primary" onClick={connect}>
          Connect Google Drive…
        </button>
      ) : (
        <>
          <Toggle value={st.auto} onChange={(v) => run('sync.setAuto', { on: v })} label="Sync automatically" hint="When Mothtune starts and every 10 minutes while it runs" />
          <div className="settings-grid">
            <label className="row">
              <span>Name of this device</span>
              <input value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
            </label>
          </div>
          <p className="muted">
            {st.running ? 'Syncing…' : st.last ? `Last sync: ${new Date(st.last.at).toLocaleString()}` : 'Not synced yet'}
            {st.last && (others.length ? ` · with ${others.join(', ')}` : ' · no other devices yet')}
          </p>
          <div className="btn-row">
            <button className="btn primary" disabled={st.running} onClick={() => run('sync.now')}>
              <Icon name="refresh" size={15} /> Sync now
            </button>
            <button className="btn ghost" disabled={st.running} onClick={() => run('sync.signOut')}>
              Disconnect
            </button>
          </div>
        </>
      )}
      {problem && <p role="alert">Sync problem: {problem}</p>}
      {st.signed_in && warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
    </>
  );
}

function StatsSettings() {
  const info = useStore((s) => s.info);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  return (
    <>
      <h2>Play counts</h2>
      <p className="muted">
        Every play is stored as an event, never as a bare counter, so monthly and lifetime numbers always agree. Estimated listening time is track
        length × plays.
      </p>
      <CloudSync />
      <h2>Export and import by hand</h2>
      <p className="muted">
        Running Mothtune in two places (say Windows and Linux, or two PCs)? Each keeps its own statistics and playlists. Export them on one and import the
        file on the other to combine them; do it both ways to keep both complete. Choose “Monthly totals” when importing (preselected for Mothtune exports):
        importing a newer export from the same computer then replaces the previous one instead of counting plays twice.
        Playlists recognise tracks by their UUID tag, so they survive moving, renaming and converting files as long as the tag is kept.
      </p>
      <div className="settings-grid">
        <label className="row">
          <span>Name of this computer in exports</span>
          <input value={ui.exportSource} placeholder={info?.hostname || 'This computer'} onChange={(e) => setUi({ exportSource: e.target.value })} />
        </label>
      </div>
      <div className="btn-row">
        <button className="btn primary" onClick={showExport}>
          <Icon name="upload" size={15} /> Export play counts & playlists…
        </button>
        <button className="btn ghost" onClick={showImport}>
          <Icon name="download" size={15} /> Import play counts & playlists…
        </button>
        <button className="btn ghost" onClick={() => useStore.getState().navigate({ kind: 'stats' })}>
          Import history & undo
        </button>
      </div>
      <h2>Reset</h2>
      <p className="muted">
        Sets every play count back to zero: counted plays, manual edits and imports are removed (imports are marked as undone). A copy of the database is
        saved in the snapshots folder first. To reset only some tracks, select them and use Play count → Reset in their right-click menu.
      </p>
      <button className="btn danger" onClick={() => resetPlayCounts(null)}>
        <Icon name="refresh" size={15} /> Reset all play counts…
      </button>
      <h3>Import file format</h3>
      <p className="muted small">CSV (comma or semicolon separated, with a header row). Identify tracks by <code>uuid</code>, or by <code>path</code> relative to the music folder for files without UUID:</p>
      <pre className="small-pre">{`uuid,year,month,plays
8f4c2a5e-1111-4222-8333-944455556666,2024,3,12
8f4c2a5e-1111-4222-8333-944455556666,2024,4,7`}</pre>
      <p className="muted small">or with a combined month column: <code>uuid,month,plays</code> where month is <code>2024-03</code> (or <code>undated</code>).</p>
      <p className="muted small">JSON (this is also what “Export” writes):</p>
      <pre className="small-pre">{`{
  "format": "mothtune-playcounts",
  "source": "Laptop",
  "records": [
    { "uuid": "8f4c2a5e-…", "month": "2024-03", "plays": 12 },
    { "path": "Artist/Album/01 Song.flac", "month": "2024-03", "plays": 2 }
  ]
}`}</pre>
      <p className="muted small">
        On import you choose whether the numbers are new plays (added) or complete monthly totals. Every import can be reviewed before applying and undone
        later from the Statistics page.
      </p>
    </>
  );
}

function HealthSettings({ sub }: { sub?: string }) {
  const scanning = useStore((s) => !!s.scan);
  return (
    <>
      <div className="health-head">
        <div className="grow">
          <h2>Library health</h2>
          <p className="muted">Tracks that need attention. Nothing is changed until you choose to.</p>
        </div>
        <button className="btn ghost" disabled={scanning} onClick={() => call('library.rescan')}>
          <Icon name="refresh" size={15} /> {scanning ? 'Scanning…' : 'Scan again'}
        </button>
      </div>
      <div className="health-embed">
        <LibraryView view={{ kind: 'health', sub }} embedded />
      </div>
    </>
  );
}

function DisplaySettings() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  return (
    <>
      <h2>Display mode</h2>
      <p className="muted">One mode for every page (folders, playlists, search, history). Switch anywhere with the buttons in the toolbar or Ctrl+1 / 2 / 3.</p>
      <div className="settings-grid">
        <label className="row">
          <span>Mode</span>
          <Segmented
            value={ui.displayMode}
            options={[
              { value: 'grid', label: 'Grid', icon: 'grid' },
              { value: 'hybrid', label: 'Hybrid', icon: 'hybrid' },
              { value: 'list', label: 'List', icon: 'list' },
            ]}
            onChange={(v) => setUi({ displayMode: v })}
          />
        </label>
      </div>
      <h2>Hybrid</h2>
      <p className="muted">Compact tracks with cover, several side by side on each line.</p>
      <div className="settings-grid">
        <Slider
          label="Tracks per line"
          min={0}
          max={8}
          step={1}
          value={ui.hybridColumns}
          onChange={(v) => setUi({ hybridColumns: v })}
          format={(v) => (v === 0 ? 'Automatic (as many as fit)' : `${v} (fewer if the window is narrow)`)}
        />
        <Slider
          label="Minimum track width"
          min={200}
          max={600}
          step={10}
          value={ui.hybridMinWidth}
          onChange={(v) => setUi({ hybridMinWidth: v })}
          format={(v) => `${v} px${ui.hybridColumns ? ' (used in automatic mode)' : ''}`}
        />
      </div>
      <h2>Grid</h2>
      <div className="settings-grid">
        <Slider label="Card size" min={120} max={320} step={4} value={ui.gridSize} onChange={(v) => setUi({ gridSize: v })} format={(v) => v + ' px'} />
        <label className="row">
          <span>Leftover space in a row</span>
          <Segmented
            value={ui.gridSpacing}
            options={[
              { value: 'spread', label: 'Spread between cards' },
              { value: 'stretch', label: 'Grow the cards' },
            ]}
            onChange={(v) => setUi({ gridSpacing: v })}
          />
        </label>
        <p className="muted small">Either way rows fill the full width, so there is no empty strip on the right.</p>
      </div>
      <h2>Folders</h2>
      <div className="settings-grid">
        <label className="row">
          <span>Double-clicking a folder</span>
          <Segmented
            value={ui.folderDoubleClick}
            options={[
              { value: 'play', label: 'Plays it' },
              { value: 'expand', label: 'Expands it' },
            ]}
            onChange={(v) => setUi({ folderDoubleClick: v })}
          />
        </label>
        <p className="muted small">Playing respects the shuffle setting: with shuffle on, playback starts at a random track of the folder.</p>
        <Toggle value={ui.showFolderCounts} onChange={(v) => setUi({ showFolderCounts: v })} label="Show track counts in the folder tree" />
        <Toggle value={ui.confirmDestructive} onChange={(v) => setUi({ confirmDestructive: v })} label="Ask before changing many files at once" hint="Confirmation for cover replacement and lyrics overwriting on several tracks." />
      </div>
    </>
  );
}

function VizSettingsPage() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const v = ui.viz;
  const set = (patch: Partial<typeof v>) => setUi({ viz: { ...v, ...patch } });
  return (
    <>
      <h2>Spectrum</h2>
      <p className="muted">A live frequency display of what is playing. The analysis runs only while a spectrum is visible and costs very little.</p>
      <div className="settings-grid">
        <Toggle value={v.enabled} onChange={(x) => set({ enabled: x })} label="Show the spectrum" />
      </div>
      <div className={'settings-grid' + (v.enabled ? '' : ' disabled')}>
        <div className="viz-preview">{v.enabled && <Spectrum height={80} />}</div>
        <label className="row">
          <span>Style</span>
          <Segmented
            value={v.style}
            options={[
              { value: 'bars', label: 'Bars' },
              { value: 'mirror', label: 'Mirrored' },
              { value: 'line', label: 'Curve' },
            ]}
            onChange={(x) => set({ style: x })}
          />
        </label>
        <Slider label="Bands" min={16} max={96} step={4} value={v.bars} onChange={(x) => set({ bars: x })} format={(x) => String(x)} />
        <Slider label="Strength" min={0.15} max={1} step={0.05} value={v.opacity} onChange={(x) => set({ opacity: x })} format={(x) => Math.round(x * 100) + '%'} />
        <Toggle value={v.peaks} onChange={(x) => set({ peaks: x })} label="Falling peak markers" />
        <h3>Where</h3>
        <Toggle value={v.inPlaybar} onChange={(x) => set({ inPlaybar: x })} label="Behind the playback bar" />
        <Toggle value={v.inNowPlaying} onChange={(x) => set({ inNowPlaying: x })} label="Under the cover in the track information panel" />
        <Toggle value={v.inSidebar} onChange={(x) => set({ inSidebar: x })} label="At the bottom of the sidebar" />
      </div>
    </>
  );
}

function LyricsSettings() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const la = ui.lyricsAuto;
  const cc = ui.clipboardCover;
  return (
    <>
      <h2>Finding lyrics for several tracks</h2>
      <p className="muted">
        Select tracks (or right-click a folder or playlist) and choose “Find lyrics online…”. A window opens with the tracks on the left; each one is
        looked up on LRCLIB and the best match (same artist and title, length within a few seconds) is shown on the right, where you can pick another
        match, switch between synced and plain, or edit the text. Nothing is written until you press Apply, and only for the ticked tracks.
      </p>
      <div className="settings-grid">
        <Toggle value={la.preferSynced} onChange={(x) => setUi({ lyricsAuto: { ...la, preferSynced: x } })} label="Prefer synced (time-stamped) lyrics" hint="Synced lyrics scroll along with the song; plain text is used when there are none." />
        <Toggle value={la.overwrite} onChange={(x) => setUi({ lyricsAuto: { ...la, overwrite: x } })} label="Also search tracks that already have lyrics" hint="Off: tracks with lyrics are listed but not searched (you can still search them one by one). Can also be changed in the lyrics window." />
      </div>
      <h2>Copied image as cover</h2>
      <p className="muted">
        “Use copied image as cover” (right-click tracks or a folder) embeds the image on the clipboard — a copied picture, or an image file copied in the
        file manager — as the front cover. Other pictures in the files are kept.
      </p>
      <div className="settings-grid">
        <Slider
          label="Shrink large images to"
          min={0}
          max={3000}
          step={100}
          value={cc.maxSize}
          onChange={(x) => setUi({ clipboardCover: { ...cc, maxSize: x } })}
          format={(x) => (x === 0 ? 'Keep original size' : `${x} px (longest side)`)}
        />
        <label className="row">
          <span>Store as</span>
          <Segmented
            value={cc.format}
            options={[
              { value: 'jpeg', label: 'JPEG (small)' },
              { value: 'png', label: 'PNG (lossless)' },
              { value: 'keep', label: 'As copied' },
            ]}
            onChange={(x) => setUi({ clipboardCover: { ...cc, format: x } })}
          />
        </label>
      </div>
    </>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['Ctrl + → / ←', 'Next / previous track'],
  ['Shift + → / ←', 'Seek 10 seconds'],
  ['Ctrl + F', 'Search'],
  ['Ctrl + L', 'Lyrics'],
  ['Ctrl + Q', 'Queue panel'],
  ['Ctrl + 1 / 2 / 3', 'Grid / hybrid / list'],
  ['Ctrl + + / − / 0', 'Zoom in / out / reset'],
  ['Ctrl + E', 'Edit metadata of the selection'],
  ['Ctrl + A', 'Select all tracks'],
  ['Arrow keys', 'Move the selection (←/→ in grid and hybrid)'],
  ['Enter', 'Play the selection'],
  ['Delete', 'Remove from playlist / queue'],
  ['Alt + ← / →', 'Back / forward'],
  ['Mouse back / forward', 'Back / forward'],
  ['Right-click a tag', '“All tracks by …” for artists, genres, albums…'],
  ['Double-click a folder', 'Play it (see Views & layout)'],
];

function Shortcuts() {
  return (
    <>
      <h2>Keyboard & mouse</h2>
      <dl className="shortcuts">
        {SHORTCUTS.map(([k, d]) => (
          <div key={k}>
            <dt>
              {k.split(' ').map((p, i) => (p === '+' || p === '/' ? <span key={i}> {p} </span> : <kbd key={i}>{p}</kbd>))}
            </dt>
            <dd>{d}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

interface SnapshotItem {
  name: string;
  bytes: number;
  modified: number;
  daily: boolean;
}

interface StorageInfo {
  data_dir: string;
  cache_dir: string;
  art_dir: string;
  snapshots_dir: string;
  total_bytes: number;
  artwork: {
    bytes: number;
    files: number;
    full_bytes: number;
    full_files: number;
    legacy_full_bytes: number;
    legacy_full_files: number;
    thumb_bytes: number;
    thumb_files: number;
    bg_bytes: number;
    bg_files: number;
    meta_bytes: number;
    meta_files: number;
    marker_bytes: number;
    marker_files: number;
    other_bytes: number;
    other_files: number;
  };
  database: { bytes: number; wal_bytes: number; shm_bytes: number; total_bytes: number };
  playlist_covers: { bytes: number; files: number };
  snapshots: { bytes: number; files: number; items: SnapshotItem[] };
}

const storageSize = (bytes?: number) => (bytes && bytes > 0 ? fmtSize(bytes) : '0 B');
const storageFiles = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;

interface BackupInfo {
  device: string;
  created_at: number;
  moving: boolean;
  tracks: number;
  plays: number;
  ratings: number;
  playlists: number;
}
const contents = (i: BackupInfo) => `${plural(i.tracks, 'track')}, ${plural(i.plays, 'play')}, ${plural(i.ratings, 'rating')}, ${plural(i.playlists, 'playlist')}`;

/** Asks for a backup file, imports it and restarts. */
export async function importBackup() {
  const toast = useStore.getState().toast;
  try {
    const [path] = await bridge.dialog('open', { title: 'Import a backup', filters: [{ name: 'Mothtune backup', extensions: ['mothtune'] }, { name: 'All files', extensions: ['*'] }] });
    if (!path) return;
    const info: BackupInfo = await call('backup.inspect', { path });
    const choice = await bridge.dialog('confirm', {
      title: 'Import a backup',
      message: `Import the backup of “${info.device}” from ${new Date(info.created_at * 1000).toLocaleDateString()}?`,
      detail:
        `${contents(info)}\n\nIt replaces what is in Mothtune here; a copy of the current library is kept in the snapshots folder. Mothtune then restarts.\n\n` +
        'Move here: this takes over as the same sync device. Stop using the old one.\nCopy here: for using both. This becomes a new sync device.',
      buttons: ['Cancel', 'Copy here', 'Move here'],
      defaultId: info.moving ? 2 : 1,
    });
    if (!choice) return;
    await call('backup.import', { path, keep_identity: choice === 2 });
    bridge.win('restart');
  } catch (e: any) {
    toast(String(e.message || e), 'error');
  }
}

function BackupSettings() {
  const info = useStore((s) => s.info);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const save = async (moving: boolean) => {
    const toast = useStore.getState().toast;
    const name = (info?.hostname || 'computer').replace(/[^\w-]+/g, '-');
    const path = await bridge.dialog('save', {
      title: moving ? 'Move Mothtune' : 'Save a backup',
      defaultPath: `mothtune-${name}-${new Date().toISOString().slice(0, 10)}.mothtune`,
      filters: [{ name: 'Mothtune backup', extensions: ['mothtune'] }],
    });
    if (!path) return;
    setBusy(true);
    try {
      const r: BackupInfo = await call('backup.export', { path, moving });
      setMoved(moving);
      toast(`Saved: ${contents(r)}`, 'ok', { label: 'Show file', run: () => bridge.reveal(path) });
    } catch (e: any) {
      toast(String(e.message || e), 'error');
    }
    setBusy(false);
  };
  return (
    <>
      <h2>Backup &amp; moving</h2>
      <p className="muted">
        One file with your library, play counts, ratings, playlists and all settings. Your music and the Google sign-in are not in it. The file shows what
        you listen to, so keep it private.
      </p>
      <div className="btn-row">
        <button className="btn primary" disabled={busy} onClick={() => save(false)}>
          <Icon name="save" size={15} /> Save a backup…
        </button>
        <button className="btn ghost" disabled={busy} onClick={() => save(true)}>
          Move to another computer…
        </button>
      </div>
      <p className="muted small">
        Moving also switches off automatic sync here, so that the new place can take over as the same sync device. Nothing is deleted.
      </p>
      {moved && <p role="status">Import the file in the new place and choose “Move here”. Automatic sync is now off here; leave it off.</p>}
      <h2>Import</h2>
      <p className="muted">Replaces what is in Mothtune here. A copy of the current library is kept in the snapshots folder.</p>
      <button className="btn ghost" disabled={busy} onClick={importBackup}>
        <Icon name="download" size={15} /> Choose a backup…
      </button>
    </>
  );
}

function StorageRows({ rows }: { rows: [string, number, number?][] }) {
  return (
    <div className="storage-rows">
      {rows.map(([label, bytes, files]) => (
        <div key={label}>
          <span>{label}</span>
          <span className="storage-val">
            {storageSize(bytes)}
            {files != null && <small>{storageFiles(files)}</small>}
          </span>
        </div>
      ))}
    </div>
  );
}

function StorageSettings() {
  const [st, setSt] = useState<StorageInfo | null>(null);
  const [browser, setBrowser] = useState<BrowserCacheInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const [s, b] = await Promise.all([
        call<StorageInfo>('storage.info'),
        bridge.browserCacheInfo ? bridge.browserCacheInfo() : Promise.resolve(null),
      ]);
      setSt(s);
      setBrowser(b);
      setError(null);
    } catch (e: any) {
      setError(String(e?.message || e));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const after = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e: any) {
      useStore.getState().toast(String(e?.message || e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const clearArt = async () => {
    if (!st || busy) return;
    const ok = await confirmDialog(
      'Clear artwork cache',
      `Delete ${storageSize(st.artwork.bytes)} of cached artwork?\n\nCovers and thumbnails are rebuilt automatically when you next browse or play your music. Music files, ratings, play history and playlists are not affected.`,
      'Clear artwork cache',
      true,
    );
    if (!ok) return;
    await after(async () => {
      const r = await call('storage.clearArt');
      useStore
        .getState()
        .toast(
          r.failed
            ? `Artwork cache: ${storageSize(r.freed)} freed; ${r.failed} ${r.failed === 1 ? 'file' : 'files'} could not be removed`
            : `Artwork cache cleared: ${storageSize(r.freed)} freed`,
          r.failed ? 'info' : 'ok',
        );
    });
  };

  const clearBrowser = async () => {
    if (busy) return;
    const before = browser?.bytes || 0;
    const ok = await confirmDialog(
      'Clear browser caches',
      `Delete ${storageSize(before)} of Chromium browser caches?\n\nHTTP, code and GPU/shader caches are rebuilt automatically as needed. Music files and library data are not affected.`,
      'Clear browser caches',
      true,
    );
    if (!ok) return;
    await after(async () => {
      const r = await bridge.clearBrowserCaches();
      // Chromium immediately recreates a few tiny cache files while running;
      // only mention a pending clean-up when a noticeable amount is left.
      if (r.remaining > 64 * 1024)
        useStore.getState().toast(
          r.freed > 0
            ? `Freed ${storageSize(r.freed)}. Some cache files are still in use and will be cleared the next time Mothtune starts.`
            : 'Some browser cache files are in use. They will be cleared the next time Mothtune starts.',
          'info',
        );
      else useStore.getState().toast(`Browser caches cleared: ${storageSize(r.freed)} freed`, 'ok');
    });
  };

  const deleteSnapshot = async (s: SnapshotItem) => {
    if (busy) return;
    const ok = await confirmDialog(
      'Delete snapshot',
      `Delete the database snapshot "${s.name}" (${storageSize(s.bytes)})?\n\nThis backup will be permanently removed. The current library database, music files, ratings and play history are not affected.`,
      'Delete snapshot',
      true,
    );
    if (!ok) return;
    await after(async () => {
      const r = await call('storage.deleteSnapshot', { name: s.name });
      useStore.getState().toast(`Snapshot deleted: ${storageSize(r.freed)} freed`, 'ok');
    });
  };

  const daily = (st?.snapshots.items || []).filter((s) => s.daily);
  const olderDaily = [...daily].sort((a, b) => a.name.localeCompare(b.name)).slice(0, Math.max(0, daily.length - 3));
  const olderBytes = olderDaily.reduce((sum, s) => sum + s.bytes, 0);

  const pruneDaily = async () => {
    if (busy || !olderDaily.length) return;
    const ok = await confirmDialog(
      'Delete older daily snapshots',
      `Delete ${olderDaily.length} older daily ${olderDaily.length === 1 ? 'snapshot' : 'snapshots'} (${storageSize(olderBytes)})?\n\nThe 3 newest daily snapshots and all named safety copies are kept.`,
      'Delete older snapshots',
      true,
    );
    if (!ok) return;
    await after(async () => {
      const r = await call('storage.pruneSnapshots', { keep: 3 });
      useStore.getState().toast(`Deleted ${r.removed} older daily ${r.removed === 1 ? 'snapshot' : 'snapshots'}: ${storageSize(r.freed)} freed`, 'ok');
    });
  };

  const openFolder = async () => {
    if (!st) return;
    const err = await bridge.openPath(st.data_dir);
    if (err) useStore.getState().toast('Could not open the data folder: ' + err, 'error');
  };

  const total = (st?.total_bytes || 0) + (browser?.bytes || 0);
  const artRows: [string, number, number?][] = st
    ? [
        ['Full covers (max 1024 px)', st.artwork.full_bytes, st.artwork.full_files],
        ...(st.artwork.legacy_full_bytes > 0
          ? ([['Old full covers (outdated)', st.artwork.legacy_full_bytes, st.artwork.legacy_full_files]] as [string, number, number?][])
          : []),
        ['Thumbnails', st.artwork.thumb_bytes, st.artwork.thumb_files],
        ['Backdrops', st.artwork.bg_bytes, st.artwork.bg_files],
        ['Metadata & markers', st.artwork.meta_bytes + st.artwork.marker_bytes, st.artwork.meta_files + st.artwork.marker_files],
        ...(st.artwork.other_bytes > 0 ? ([['Other', st.artwork.other_bytes, st.artwork.other_files]] as [string, number, number?][]) : []),
      ]
    : [];

  return (
    <>
      <h2>Storage & cache</h2>
      <p className="muted">
        Mothtune keeps your library database in the data folder and caches artwork and browser data next to it. Caches can be cleared at any time; your music
        files, ratings, play history and playlists are not affected.
      </p>
      {error && <p className="warn">Could not read storage usage: {error}</p>}
      {!st ? (
        <p className="muted">Calculating…</p>
      ) : (
        <>
          <div className="kpis small">
            <div className="kpi">
              <b>{storageSize(total)}</b>
              <span>total app data</span>
            </div>
            <div className="kpi">
              <b>{storageSize(st.artwork.bytes)}</b>
              <span>artwork cache</span>
            </div>
            <div className="kpi">
              <b>{storageSize(st.database.total_bytes)}</b>
              <span>database</span>
            </div>
            <div className="kpi">
              <b>{storageSize(st.snapshots.bytes)}</b>
              <span>snapshots</span>
            </div>
            <div className="kpi">
              <b>{storageSize(browser?.bytes || 0)}</b>
              <span>browser caches</span>
            </div>
          </div>
          <div className="row gap storage-actions">
            <button className="btn ghost" disabled={busy} onClick={() => void after(async () => {})}>
              <Icon name="refresh" size={15} /> Refresh
            </button>
            <button className="btn ghost" disabled={busy} onClick={openFolder}>
              <Icon name="folder" size={15} /> Open data folder
            </button>
            <span className="muted small storage-path" title={st.data_dir}>
              {st.data_dir}
            </span>
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <div>
                <h3>Artwork cache</h3>
                <p className="muted small">
                  Covers, thumbnails and backdrops generated from your music files. Cleared covers are rebuilt when you next browse or play them. Full covers
                  are stored as JPEG at up to 1024 px.
                </p>
              </div>
              <button className="btn danger" disabled={busy || !st.artwork.bytes} onClick={clearArt}>
                <Icon name="trash" size={15} /> Clear artwork cache
              </button>
            </div>
            <StorageRows rows={artRows} />
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <div>
                <h3>Library database</h3>
                <p className="muted small">
                  Your library index, ratings, play history, playlists and settings. Keep these files intact; database snapshots can restore personal data
                  after a mistake.
                </p>
              </div>
            </div>
            <StorageRows
              rows={[
                ['library.db', st.database.bytes],
                ['library.db-wal (write-ahead log)', st.database.wal_bytes],
                ['library.db-shm (shared memory)', st.database.shm_bytes],
                ...(st.playlist_covers.files > 0
                  ? ([['Playlist covers', st.playlist_covers.bytes, st.playlist_covers.files]] as [string, number, number?][])
                  : []),
              ]}
            />
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <div>
                <h3>Database snapshots</h3>
                <p className="muted small">
                  A daily copy of the database is kept in the snapshots folder (last 10 days), plus a copy before every play-count reset. Named safety
                  copies stay until you delete them.
                </p>
              </div>
              {olderDaily.length > 0 && (
                <button className="btn small ghost" disabled={busy} onClick={pruneDaily}>
                  Keep latest 3 daily
                </button>
              )}
            </div>
            {st.snapshots.items.length === 0 ? (
              <p className="muted small">No snapshots yet.</p>
            ) : (
              <div className="storage-snapshots">
                {st.snapshots.items.map((s) => (
                  <div className="storage-snapshot-row" key={s.name}>
                    <div className="grow">
                      <div className="storage-snap-name">
                        {s.name}
                        <span className={'storage-pill' + (s.daily ? '' : ' named')}>{s.daily ? 'Daily' : 'Safety copy'}</span>
                      </div>
                      <small className="muted">{fmtDate(s.modified, true)}</small>
                    </div>
                    <span className="storage-snap-size">{storageSize(s.bytes)}</span>
                    <button className="btn small ghost danger" disabled={busy} onClick={() => deleteSnapshot(s)}>
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <div>
                <h3>Browser caches</h3>
                <p className="muted small">
                  Chromium's HTTP, code and GPU/shader caches. Safe to delete; they are rebuilt automatically as needed. Files in use while Mothtune is
                  running are cleared the next time it starts.
                </p>
              </div>
              <button className="btn danger" disabled={busy || !(browser?.bytes || 0)} onClick={clearBrowser}>
                <Icon name="trash" size={15} /> Clear browser caches
              </button>
            </div>
            {browser && browser.dirs.length > 0 ? (
              <StorageRows rows={browser.dirs.map((d) => [d.name, d.bytes, d.files] as [string, number, number])} />
            ) : (
              <p className="muted small">No browser caches to clear.</p>
            )}
            {browser?.root && (
              <p className="muted small storage-browser-path" title={browser.root}>
                Location: {browser.root}
              </p>
            )}
          </div>
        </>
      )}
    </>
  );
}

function About() {
  const info = useStore((s) => s.info);
  return (
    <>
      <h2>About Mothtune</h2>
      <p>A desktop music player. Audio engine: FFmpeg decoding, TagLib metadata, SQLite library; interface: Electron.</p>
      <dl className="about">
        <dt>Data folder</dt>
        <dd>
          {info?.data_dir} <a onClick={() => bridge.reveal(info?.data_dir + '/library.db')}>open</a>
        </dd>
        <dt>Database snapshots</dt>
        <dd>A daily copy of your personal data (plays, ratings, playlists) is kept in the snapshots folder (last 10 days), plus a copy before every play-count reset.</dd>
        <dt>Supported formats</dt>
        <dd>{(info?.formats || []).join(', ')}</dd>
      </dl>
    </>
  );
}
