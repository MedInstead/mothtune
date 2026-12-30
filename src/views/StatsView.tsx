import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge, call } from '../lib/api';
import { useStore } from '../lib/store';
import { fmtDate, fmtLong, isoDay, monthLabel, plural } from '../lib/format';
import { playAll, playFrom, resetPlayCounts, trackHint, trackMenu } from '../lib/actions';
import { displayMulti } from '../lib/meta';
import { BarChart, Heatmap } from '../components/Charts';
import { Cover } from '../components/TrackView';
import { Icon } from '../components/Icon';
import { CloudSyncButton } from '../components/CloudSyncButton';
import { confirmDialog, Modal, openMenu, Segmented, showModal } from '../components/ui';

type Preset = 'month' | 'lastmonth' | 'year' | 'lastyear' | '12m' | 'all' | 'custom';

function rangeFor(p: Preset, custom: { from: string; to: string }): { from: string; to: string } | null {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (p) {
    case 'month':
      return { from: isoDay(new Date(y, m, 1)), to: isoDay(new Date(y, m + 1, 0)) };
    case 'lastmonth':
      return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
    case 'year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'lastyear':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case '12m':
      return { from: isoDay(new Date(y, m - 11, 1)), to: isoDay(new Date(y, m + 1, 0)) };
    case 'custom':
      return custom;
    default:
      return null;
  }
}

/** The period of equal length right before `r` (month→previous month, year→previous year). */
function previousRange(r: { from: string; to: string }): { from: string; to: string } {
  const a = new Date(r.from + 'T00:00:00');
  const b = new Date(r.to + 'T00:00:00');
  const wholeMonths = a.getDate() === 1 && new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate() === b.getDate();
  if (wholeMonths) {
    const months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
    return { from: isoDay(new Date(a.getFullYear(), a.getMonth() - months, 1)), to: isoDay(new Date(a.getFullYear(), a.getMonth(), 0)) };
  }
  const days = Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
  return { from: isoDay(new Date(a.getTime() - days * 86400000)), to: isoDay(new Date(a.getTime() - 86400000)) };
}

function fillTimeline(tl: any[], unit: string, range: { from: string; to: string } | null) {
  const map = new Map<string, any>(tl.map((x) => [x.key, x]));
  const keys: string[] = [];
  if (!range) {
    if (!tl.length) return [];
    range = { from: tl[0].key + '-01', to: tl[tl.length - 1].key + '-01' };
  }
  const a = new Date(range.from + 'T00:00:00');
  const b = new Date(range.to + 'T00:00:00');
  if (unit === 'day') {
    for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) keys.push(isoDay(d));
  } else {
    for (let d = new Date(a.getFullYear(), a.getMonth(), 1); d <= b; d.setMonth(d.getMonth() + 1)) keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return keys.map((k) => ({ key: k, plays: map.get(k)?.plays ?? 0, seconds: map.get(k)?.seconds ?? 0 }));
}

function delta(a: number, b: number | undefined) {
  if (b == null) return null;
  if (!b) return a ? '+∞' : '±0';
  const d = ((a - b) / b) * 100;
  return `${d >= 0 ? '+' : ''}${d.toFixed(0)}%`;
}

export function StatsView() {
  const libVersion = useStore((s) => s.libVersion);
  const [preset, setPreset] = useState<Preset>('12m');
  const [custom, setCustom] = useState({ from: isoDay(new Date(new Date().getFullYear(), 0, 1)), to: isoDay(new Date()) });
  const [compare, setCompare] = useState(false);
  const [metric, setMetric] = useState<'plays' | 'seconds'>('plays');
  const [tab, setTab] = useState<'tracks' | 'artists' | 'genres' | 'folders'>('tracks');
  const [data, setData] = useState<any>(null);
  const [prev, setPrev] = useState<any>(null);
  const [filter, setFilter] = useState('');
  const [desc, setDesc] = useState(true);
  const range = useMemo(() => rangeFor(preset, custom), [preset, custom]);

  useEffect(() => {
    call('stats.overview', { range, top: 100 }).then(setData);
    if (compare && range) call('stats.overview', { range: previousRange(range), top: 100 }).then(setPrev);
    else setPrev(null);
  }, [JSON.stringify(range), compare, libVersion]);

  const timeline = useMemo(() => (data ? fillTimeline(data.timeline, data.timeline_unit, range) : []), [data, range]);
  const prevTimeline = useMemo(() => (prev && range ? fillTimeline(prev.timeline, prev.timeline_unit, previousRange(range)) : null), [prev, range]);

  const topList = useMemo(() => {
    if (!data) return [];
    const src = tab === 'tracks' ? data.top_tracks : tab === 'artists' ? data.top_artists : tab === 'genres' ? data.top_genres : data.top_folders;
    const f = filter.toLowerCase();
    const list = src.filter((x: any) => !f || JSON.stringify(x).toLowerCase().includes(f));
    return desc ? list : [...list].reverse();
  }, [data, tab, filter, desc]);

  if (!data) return <div className="page" />;
  const labelFor = (k: string) => (data.timeline_unit === 'day' ? String(Number(k.slice(8))) : monthLabel(k));
  // the year only where it starts, so the months fit in a narrow window
  const axisLabel = (k: string, i: number) => (data.timeline_unit === 'day' || i === 0 || k.endsWith('-01') ? labelFor(k) : labelFor(k).replace(/\s*\d{4}$/, ''));
  const prevRange = range ? previousRange(range) : null;

  return (
    <div
      className="page stats-page"
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        if ((e.target as HTMLElement).closest('input, textarea, select')) return;
        openMenu(e, [
          { label: 'Recap…', icon: 'heart', disabled: !range, run: () => range && showRecap(range) },
          { label: 'Import play counts & playlists…', icon: 'download', run: () => showImport() },
          { label: 'Export play counts & playlists…', icon: 'upload', run: () => showExport() },
          { separator: true },
          { label: 'Reset play counts…', icon: 'trash', danger: true, run: () => resetPlayCounts(null) },
        ]);
      }}
    >
      <div className="page-head">
        <div>
          <h1>Statistics</h1>
          <p className="muted">{range ? `${fmtDate(Date.parse(range.from + 'T00:00:00') / 1000)} – ${fmtDate(Date.parse(range.to + 'T00:00:00') / 1000)}` : 'All time'}{compare && prevRange ? ` · compared with ${fmtDate(Date.parse(prevRange.from + 'T00:00:00') / 1000)} – ${fmtDate(Date.parse(prevRange.to + 'T00:00:00') / 1000)}` : ''}</p>
        </div>
        <div className="head-actions">
          <CloudSyncButton />
          <button className="btn ghost" onClick={() => range && showRecap(range)} disabled={!range}>
            <Icon name="heart" size={15} /> Recap
          </button>
          <button className="btn ghost" onClick={() => showImport()}>
            <Icon name="download" size={15} /> Import
          </button>
          <button className="btn ghost" onClick={() => showExport()}>
            <Icon name="upload" size={15} /> Export
          </button>
        </div>
      </div>
      <div className="toolbar wrap">
        <Segmented
          value={preset}
          options={[
            { value: 'month', label: 'This month' },
            { value: 'lastmonth', label: 'Last month' },
            { value: 'year', label: 'This year' },
            { value: 'lastyear', label: 'Last year' },
            { value: '12m', label: '12 months' },
            { value: 'all', label: 'All time' },
            { value: 'custom', label: 'Custom' },
          ]}
          onChange={setPreset}
        />
        {preset === 'custom' && (
          <span className="inline">
            <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            –
            <input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </span>
        )}
        <span className="grow" />
        <label className="inline-check">
          <input type="checkbox" checked={compare} disabled={!range} onChange={(e) => setCompare(e.target.checked)} /> Compare with previous period
        </label>
      </div>

      <div className="kpis">
        <div className="kpi">
          <b>{data.plays.toLocaleString()}</b>
          <span>plays</span>
          {prev && <em className={data.plays >= prev.plays ? 'up' : 'down'}>{delta(data.plays, prev.plays)}</em>}
        </div>
        <div className="kpi">
          <b>{fmtLong(data.seconds)}</b>
          <span>estimated listening time</span>
          {prev && <em className={data.seconds >= prev.seconds ? 'up' : 'down'}>{delta(data.seconds, prev.seconds)}</em>}
        </div>
        <div className="kpi">
          <b>{data.tracks.toLocaleString()}</b>
          <span>different tracks</span>
          {prev && <em className={data.tracks >= prev.tracks ? 'up' : 'down'}>{delta(data.tracks, prev.tracks)}</em>}
        </div>
        <div className="kpi" title={data.top_artists[0]?.name}>
          <b>{data.top_artists[0]?.name ?? '—'}</b>
          <span>top artist</span>
        </div>
      </div>

      <section className="card-section">
        <div className="section-head">
          <h3>{data.timeline_unit === 'day' ? 'Daily' : 'Monthly'} listening</h3>
          <Segmented value={metric} options={[{ value: 'plays', label: 'Plays' }, { value: 'seconds', label: 'Time' }]} onChange={setMetric} />
        </div>
        {timeline.length ? (
          <BarChart
            data={timeline.map((t) => ({ key: t.key, value: metric === 'plays' ? t.plays : t.seconds }))}
            compare={prevTimeline ? prevTimeline.map((t) => ({ key: t.key, value: metric === 'plays' ? t.plays : t.seconds })) : undefined}
            labelFor={labelFor}
            axisLabel={axisLabel}
            time={metric === 'seconds'}
            format={(v) => (metric === 'plays' ? plural(v, 'play') : fmtLong(v))}
            onPick={(k) => {
              if (data.timeline_unit === 'month') {
                const [y, m] = k.split('-').map(Number);
                setCustom({ from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) });
                setPreset('custom');
              }
            }}
          />
        ) : (
          <p className="muted">No plays in this period.</p>
        )}
        {data.timeline_unit === 'month' && <p className="muted small">Click a month to see its days. Imported and manually edited plays are counted per month.</p>}
      </section>

      <div className="stats-columns">
        <section className="card-section grow2">
          <div className="section-head">
            <Segmented
              value={tab}
              options={[
                { value: 'tracks', label: 'Tracks' },
                { value: 'artists', label: 'Artists' },
                { value: 'genres', label: 'Genres' },
                { value: 'folders', label: 'Folders' },
              ]}
              onChange={setTab}
            />
            <div className="searchbox small">
              <Icon name="search" size={13} />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" />
            </div>
            <button className="btn small ghost" onClick={() => setDesc(!desc)} title="Sort by play count">
              Plays <Icon name={desc ? 'down' : 'up'} size={12} />
            </button>
            {tab === 'tracks' && (
              <button className="btn small ghost" onClick={() => playAll(topList.map((x: any) => x.file_id).filter(Boolean), 'Top tracks', 'ordered')}>
                <Icon name="play" size={13} /> Play these
              </button>
            )}
          </div>
          <div className="top-list">
            {topList.map((x: any, i: number) => {
              const max = desc ? topList[0]?.plays : topList[topList.length - 1]?.plays;
              return (
                <div
                  key={x.identity ?? x.name}
                  className="top-row"
                  onDoubleClick={() => {
                    // the whole top list, starting with this track
                    if (!x.file_id || tab !== 'tracks') return;
                    const withIds = topList.filter((y: any) => y.file_id);
                    playFrom(withIds.map((y: any) => y.file_id), withIds.indexOf(x), 'Top tracks');
                  }}
                  onContextMenu={
                    tab === 'tracks' && x.file_id
                      ? (ev) => {
                          trackMenu(ev, [x.file_id]);
                        }
                      : undefined
                  }
                >
                  <span className="rank">{desc ? i + 1 : topList.length - i}</span>
                  {tab === 'tracks' && <Cover id={x.file_id} size={34} />}
                  <div className="top-text">
                    <div>{tab === 'tracks' ? x.title || x.filename || 'Unknown track (not in library)' : tab === 'folders' ? x.name.split(/[\\/]/).pop() : x.name}</div>
                    <small className="muted">{tab === 'tracks' ? displayMulti(x.artist) : tab === 'folders' ? x.name : plural(x.tracks, 'track') + ' · ' + fmtLong(x.seconds)}</small>
                  </div>
                  <div className="top-bar">
                    <span style={{ width: `${(x.plays / Math.max(1, max)) * 100}%` }} />
                  </div>
                  <b className="top-plays">{x.plays}</b>
                </div>
              );
            })}
            {!topList.length && <p className="muted">Nothing yet.</p>}
          </div>
        </section>
        <section className="card-section">
          <h3>When you listen</h3>
          <Heatmap cells={data.habits} />
          <p className="muted small">Based on automatically counted plays (imported plays have no time of day).</p>
          <ImportHistory />
        </section>
      </div>
    </div>
  );
}

/** "2 new, 1 updated" for the playlist part of an import review; '' if nothing changes. */
function playlistChanges(p: any): string {
  if (!p) return '';
  const parts: [number, string][] = [
    [p.add, 'new'],
    [p.update, 'updated'],
    [p.delete, 'deleted'],
    [p.conflicts, p.conflicts === 1 ? 'saved copy' : 'saved copies'],
  ];
  return parts.filter(([n]) => n > 0).map(([n, l]) => `${n} ${l}`).join(', ');
}

function ImportHistory() {
  const [batches, setBatches] = useState<any[]>([]);
  const lib = useStore((s) => s.libVersion);
  useEffect(() => {
    call('import.batches').then(setBatches);
  }, [lib]);
  if (!batches.length) return null;
  return (
    <div className="imports">
      <h3>Imports</h3>
      {batches.map((b) => (
        <div key={b.id} className={'import-row' + (b.rolled_back ? ' rolled' : '')}>
          <div>
            <div>{b.source}</div>
            <small className="muted">
              {fmtDate(b.created_at, true)} · {b.mode === 'totals' ? 'monthly totals' : 'added'} · {plural(b.plays, 'play')} · {b.matched}/{b.records} matched
              {playlistChanges(b.report?.playlists) && ` · playlists: ${playlistChanges(b.report.playlists)}`}
            </small>
          </div>
          {b.rolled_back ? (
            <span className="muted small">undone</span>
          ) : (
            <button className="btn small ghost" onClick={async () => {
              if (await confirmDialog('Undo import', `Remove the ${plural(b.plays, 'play')} added by this import${playlistChanges(b.report?.playlists) ? ' and put the playlists it changed back as they were' : ''}? Other statistics are not affected.`, 'Undo import', true)) {
                const r = await call('import.rollback', { id: b.id });
                const kept: string[] = r.playlists?.skipped ?? [];
                if (kept.length) useStore.getState().toast(`Import undone. Kept as they are, because they changed since: ${kept.join(', ')}`, 'info');
              }
            }}>
              Undo
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ recap
function showRecap(range: { from: string; to: string }) {
  showModal((close) => <Recap range={range} close={close} />);
}

function Recap({ range, close }: { range: { from: string; to: string }; close: () => void }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => {
    call('stats.recap', { range }).then(setR);
  }, []);
  return (
    <Modal title="Your listening recap" onClose={close} wide={720}>
      {!r ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="recap">
          <p className="recap-range">
            {fmtDate(Date.parse(range.from + 'T00:00:00') / 1000)} – {fmtDate(Date.parse(range.to + 'T00:00:00') / 1000)}
          </p>
          <div className="recap-big">
            <div>
              <b>{fmtLong(r.seconds)}</b>
              <span>of music</span>
            </div>
            <div>
              <b>{r.plays.toLocaleString()}</b>
              <span>plays</span>
            </div>
            <div>
              <b>{r.tracks.toLocaleString()}</b>
              <span>tracks</span>
            </div>
            <div>
              <b>{r.discoveries}</b>
              <span>new discoveries</span>
            </div>
          </div>
          <div className="recap-grid">
            <div>
              <h4>Top tracks</h4>
              {r.top_tracks.slice(0, 5).map((t: any, i: number) => (
                <div key={i} className="recap-item">
                  <Cover id={t.file_id} size={38} />
                  <div>
                    <div>{t.title || t.filename || 'Unknown'}</div>
                    <small className="muted">
                      {displayMulti(t.artist)} · {plural(t.plays, 'play')}
                    </small>
                  </div>
                </div>
              ))}
            </div>
            <div>
              <h4>Top artists</h4>
              {r.top_artists.slice(0, 5).map((a: any, i: number) => (
                <div key={i} className="recap-item text">
                  <span className="rank">{i + 1}</span>
                  <div>
                    <div>{a.name}</div>
                    <small className="muted">{fmtLong(a.seconds)}</small>
                  </div>
                </div>
              ))}
              <h4>Top genres</h4>
              <p>{r.top_genres.slice(0, 5).map((g: any) => g.name).join(' · ') || '—'}</p>
            </div>
          </div>
          <div className="recap-facts">
            <span>{r.active_days} days with music</span>
            <span>Longest streak: {plural(r.longest_streak, 'day')}</span>
            {r.busiest_day && <span>Busiest day: {fmtDate(Date.parse(r.busiest_day.day + 'T00:00:00') / 1000)} ({r.busiest_day.plays} plays)</span>}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ import wizard
export async function showImport() {
  const files: string[] = await bridge.dialog('open', {
    title: 'Import play counts & playlists',
    filters: [{ name: 'Mothtune or play count export', extensions: ['csv', 'json', 'txt'] }],
  });
  if (!files.length) return;
  try {
    const pv = await call('import.preview', { path: files[0] });
    showModal((close) => <ImportReview pv={pv} path={files[0]} close={close} />);
  } catch (e: any) {
    useStore.getState().toast('Cannot read this file: ' + (e.message || e), 'error');
  }
}

const PLAYLIST_ACTION: Record<string, string> = {
  add: 'new',
  update: 'will be updated',
  delete: 'was deleted there, will be deleted here',
  keep: 'the version here is newer and stays',
  same: 'already up to date',
};

function ImportReview({ pv, path, close }: { pv: any; path: string; close: () => void }) {
  const [source, setSource] = useState<string>(pv.review.source || 'Phone');
  // another Mothtune's export holds monthly totals: re-importing a newer one
  // then replaces the older import instead of counting plays twice
  const [mode, setMode] = useState<'add' | 'totals'>(pv.review.own_export ? 'totals' : 'add');
  // plays of tracks that are not here (yet) are kept by default for a Mothtune
  // export: they attach to the track as soon as a file with its UUID appears
  const [unmatched, setUnmatched] = useState<boolean>(!!pv.review.own_export);
  const [lists, setLists] = useState<'sync' | 'replace' | 'skip'>('sync');
  const [preview, setPreview] = useState(pv);
  const [busy, setBusy] = useState(false);
  const r = preview.review;

  const pl = r.playlists;
  const hasLists = pv.review.playlists?.total > 0;
  const first = useRef(true);

  // re-run the review when the source name (overlap detection is per source) or the playlist choice changes
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const next = await call('import.preview', { path, source, playlists: lists });
        if (live) setPreview(next);
      } catch (e: any) {
        useStore.getState().toast(String(e.message || e), 'error');
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [source, lists]);

  const commit = async () => {
    if (r.already_imported && !(await confirmDialog('Already imported', `This exact file was already imported on ${fmtDate(r.already_imported.at, true)}. Import it again?`, 'Import again', true))) return;
    setBusy(true);
    try {
      const res = await call('import.commit', { preview_id: preview.preview_id, source, mode, include_unmatched: unmatched, playlists: lists });
      const changes = playlistChanges(res.playlists);
      useStore.getState().toast(`Imported ${plural(res.applied_plays, 'play')}${changes ? ` · playlists: ${changes}` : ''}`, 'ok');
      close();
    } catch (e: any) {
      useStore.getState().toast(String(e.message || e), 'error');
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Review import"
      onClose={close}
      wide={720}
      footer={
        <>
          <span className="muted grow">Nothing is changed until you press Import. Every import can be undone later.</span>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={commit} disabled={busy || (!r.records && !(hasLists && lists !== 'skip'))}>
            Import
          </button>
        </>
      }
    >
      <div className="import-grid">
        <div className="kpi small">
          <b>{r.records.toLocaleString()}</b>
          <span>records</span>
        </div>
        <div className="kpi small">
          <b>{r.total_plays.toLocaleString()}</b>
          <span>plays in file</span>
        </div>
        <div className="kpi small">
          <b>{r.matched_records.toLocaleString()}</b>
          <span>records matched</span>
        </div>
        <div className="kpi small">
          <b>{(r.unmatched_uuids.length + (r.unmatched_paths?.length ?? 0)).toLocaleString()}</b>
          <span>not found</span>
        </div>
      </div>
      {r.own_export && <p className="muted small">This file was exported by Mothtune{pv.review.source ? ` on “${pv.review.source}”` : ''}. “Monthly totals” is preselected so that importing a newer export from the same computer later replaces this one.</p>}
      {r.matched_by_path > 0 && <p className="muted small">{plural(r.matched_by_path, 'record')} matched by file path (relative to the music folder) because they have no UUID.</p>}
      <p className="muted small">
        Months {r.first_month ? monthLabel(r.first_month) : '—'} – {r.last_month ? monthLabel(r.last_month) : '—'}
      </p>
      {r.already_imported && <p className="warn">⚠ This exact file was already imported ({fmtDate(r.already_imported.at, true)}).</p>}
      {r.overlapping_records > 0 && <p className="warn">⚠ {r.overlapping_records} records cover months already imported from “{source}”.</p>}
      {r.duplicate_rows > 0 && <p className="muted small">{r.duplicate_rows} UUID/month pairs appear more than once in the file; they will be summed.</p>}
      {r.errors.length > 0 && (
        <details>
          <summary className="warn">{r.errors.length} lines could not be read</summary>
          <pre className="small-pre">{r.errors.slice(0, 50).join('\n')}</pre>
        </details>
      )}
      <label className="field">
        <span>Source name (imports are tracked per source)</span>
        <input value={source} onChange={(e) => setSource(e.target.value)} />
      </label>
      <div className="radio-cards">
        <label className={mode === 'add' ? 'on' : ''}>
          <input type="radio" checked={mode === 'add'} onChange={() => setMode('add')} />
          <b>Add these plays</b>
          <small>Each value is a number of new plays and is added to what you already have. Use this for exports that contain only plays since the last export.</small>
        </label>
        <label className={mode === 'totals' ? 'on' : ''}>
          <input type="radio" checked={mode === 'totals'} onChange={() => setMode('totals')} />
          <b>Values are monthly totals</b>
          <small>Each value is the complete count for that month on the source device. Re-importing a newer export replaces older imports from “{source}” for those months instead of adding them twice. Plays counted by Mothtune are never touched.</small>
        </label>
      </div>
      {hasLists && (
        <>
          <h4>Playlists</h4>
          <div className="radio-cards three">
            <label className={lists === 'sync' ? 'on' : ''}>
              <input type="radio" checked={lists === 'sync'} onChange={() => setLists('sync')} />
              <b>Sync</b>
              <small>The newer version of each playlist is used. If a playlist was edited on both computers, the older version is saved next to it.</small>
            </label>
            <label className={lists === 'replace' ? 'on' : ''}>
              <input type="radio" checked={lists === 'replace'} onChange={() => setLists('replace')} />
              <b>Use the file’s version</b>
              <small>Playlists in the file replace the same playlists here, even newer or deleted ones. Use this to restore a backup.</small>
            </label>
            <label className={lists === 'skip' ? 'on' : ''}>
              <input type="radio" checked={lists === 'skip'} onChange={() => setLists('skip')} />
              <b>Don’t import</b>
              <small>Only import play counts.</small>
            </label>
          </div>
          {lists !== 'skip' && pl && (
            <>
              <ul className="import-lists">
                {pl.entries.map((e: any) => (
                  <li key={e.uuid}>
                    <span>{e.name}</span>
                    <small className="muted">
                      {PLAYLIST_ACTION[e.action]}
                      {e.conflict && ' · edited on both sides, the other version is saved too'}
                      {e.kind === 'static' && e.action !== 'delete' && ` · ${plural(e.tracks, 'track')}`}
                      {e.unresolved > 0 && ` (${e.unresolved} not in this library)`}
                    </small>
                  </li>
                ))}
              </ul>
              {pl.unresolved > 0 && (
                <details>
                  <summary>{pl.unresolved.toLocaleString()} {pl.unresolved === 1 ? 'track' : 'tracks'} of these playlists {pl.unresolved === 1 ? 'is' : 'are'} not in this library</summary>
                  <p className="muted small">They stay in the playlist and appear at their place as soon as the track is added to a music folder here.</p>
                  <pre className="small-pre">{pl.missing.map((m: any) => `${m.playlist}: ${trackHint(m)}`).join('\n')}</pre>
                </details>
              )}
            </>
          )}
        </>
      )}
      {r.unmatched_uuids.length > 0 && (
        <details>
          <summary>
            {r.unmatched_uuids.length} UUIDs are not in your library ({r.unmatched_uuids.reduce((a: number, x: any) => a + x.plays, 0)} plays)
          </summary>
          <label className="inline-check">
            <input type="checkbox" checked={unmatched} onChange={(e) => setUnmatched(e.target.checked)} /> Import them anyway (they attach automatically when a file with that UUID appears)
          </label>
          <pre className="small-pre">{r.unmatched_uuids.slice(0, 200).map((u: any) => `${u.uuid}  ${u.plays}`).join('\n')}</pre>
        </details>
      )}
      {r.unmatched_paths?.length > 0 && (
        <details>
          <summary>
            {r.unmatched_paths.length} files without UUID were not found by path ({r.unmatched_paths.reduce((a: number, x: any) => a + x.plays, 0)} plays, not imported)
          </summary>
          <p className="muted small">Paths are compared relative to your music folders, so both computers need the same folder structure below them.</p>
          <pre className="small-pre">{r.unmatched_paths.slice(0, 200).map((u: any) => `${u.path}  ${u.plays}`).join('\n')}</pre>
        </details>
      )}
      <details>
        <summary>Sample records</summary>
        <pre className="small-pre">{r.sample.map((s: any) => `${s.uuid || s.path}  ${s.month}  ${s.plays}`).join('\n')}</pre>
      </details>
    </Modal>
  );
}

/** Exports play counts as a file another Mothtune (e.g. on Linux) can import. */
export function showExport() {
  showModal((close) => <ExportDialog close={close} />);
}

function ExportDialog({ close }: { close: () => void }) {
  const info = useStore((s) => s.info);
  const ui = useStore((s) => s.ui);
  const [source, setSource] = useState(ui.exportSource || info?.hostname || 'This computer');
  const [local, setLocal] = useState(true);
  const [lists, setLists] = useState(true);
  const count = useStore((s) => s.playlists.length);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const day = new Date().toISOString().slice(0, 10);
    const safe = source.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'mothtune';
    const path: string | null = await bridge.dialog('save', {
      title: 'Export play counts & playlists',
      defaultPath: `mothtune-${safe}-${day}.json`,
      filters: [{ name: 'Mothtune export', extensions: ['json'] }],
    });
    if (!path) return;
    setBusy(true);
    try {
      const r = await call('stats.export', { path, source, local_only: local, playlists: lists });
      useStore.getState().toast(`Exported ${plural(r.plays, 'play')} of ${plural(r.tracks, 'track')}${lists ? ` and ${plural(r.playlists, 'playlist')}` : ''}${r.skipped ? ` (${r.skipped} without UUID or path skipped)` : ''}`, 'ok', {
        label: 'Show file',
        run: () => bridge.reveal(r.path),
      });
      if (source !== (ui.exportSource || info?.hostname)) useStore.getState().setUi({ exportSource: source });
      close();
    } catch (e: any) {
      useStore.getState().toast(String(e.message || e), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Export play counts & playlists"
      onClose={close}
      wide={620}
      footer={
        <>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={run} disabled={busy || !source.trim()}>
            Export…
          </button>
        </>
      }
    >
      <p className="muted">
        Saves monthly play counts per track and your playlists to a file. Import it in Mothtune on another computer or system (Statistics → Import)
        to combine both. Tracks are matched by their UUID tag, or by their path inside the music folder when they have no UUID.
      </p>
      <label className="field">
        <span>Name of this computer (the importing side tracks imports per name)</span>
        <input value={source} onChange={(e) => setSource(e.target.value)} />
      </label>
      <div className="radio-cards">
        <label className={local ? 'on' : ''}>
          <input type="radio" checked={local} onChange={() => setLocal(true)} />
          <b>Only plays counted here (recommended)</b>
          <small>Plays counted on this computer and manual edits. Plays imported from elsewhere are left out, so syncing two computers back and forth never counts a play twice.</small>
        </label>
        <label className={!local ? 'on' : ''}>
          <input type="radio" checked={!local} onChange={() => setLocal(false)} />
          <b>Everything</b>
          <small>Also includes plays imported from other devices — use this to move your complete statistics to a new installation.</small>
        </label>
      </div>
      <label className="inline-check">
        <input type="checkbox" checked={lists} onChange={(e) => setLists(e.target.checked)} /> Include playlists ({count}), with their descriptions and covers
      </label>
      <p className="muted small">
        To keep two computers in sync: export on each one regularly and import the other's file with “Monthly totals”. A newer export replaces the older
        import from the same computer for the months it covers.
      </p>
    </Modal>
  );
}
