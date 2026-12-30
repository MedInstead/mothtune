// Folder, playlist, search, history and health views share this page: a
// toolbar (filter, display mode, sorting) over a TrackView. Library health
// is shown inside Settings (`embedded`).
import { useEffect, useMemo, useState } from 'react';
import { call } from '../lib/api';
import { lookupSection, sectionKey, SortKey, useStore, View } from '../lib/store';
import { fetchTracks, getTrack, useTrackCache } from '../lib/tracks';
import { basename, fmtLong, plural } from '../lib/format';
import { DISPLAY_FIELDS, fieldLabel } from '../lib/meta';
import { reviewUnresolved, applyClipboardCover, exportPlaylist, findLyrics, folderMenu, playAll, playlistMenu, queueAdd, resetPlayCounts, setPlaylistCover } from '../lib/actions';
import { TrackView } from '../components/TrackView';
import { Icon } from '../components/Icon';
import { cleanGroup, ConditionBuilder, emptyGroup, Group } from '../components/ConditionBuilder';
import { confirmDialog, MenuItem, openMenu, prompt, Segmented } from '../components/ui';
import { PlaylistCover } from '../components/PlaylistCover';
import { editSmartPlaylist } from './SmartEditor';
import { DisplayModeSwitch } from '../components/DisplayModeSwitch';

function titleFor(v: View, playlists: any[]): string {
  switch (v.kind) {
    case 'folder':
      return v.path ? basename(v.path) : 'All music';
    case 'playlist':
      return playlists.find((p) => p.id === v.id)?.name ?? 'Playlist';
    case 'search':
      return v.label ?? 'Search';
    case 'history':
      return 'Recently played';
    case 'health':
      return 'Library health';
    default:
      return '';
  }
}

export const HEALTH_TABS = [
  { value: 'conflicts', label: 'UUID conflicts' },
  { value: 'missing', label: 'Missing' },
  { value: 'offline', label: 'Offline' },
  { value: 'unreadable', label: 'Unreadable' },
  { value: 'no_uuid', label: 'No UUID' },
];

const presetFilter = (v: View): Group | null => (v.kind === 'search' && v.filter ? v.filter : null);

export function LibraryView({ view, embedded = false }: { view: View; embedded?: boolean }) {
  useTrackCache();
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const libVersion = useStore((s) => s.libVersion);
  const playlists = useStore((s) => s.playlists);
  const info = useStore((s) => s.info);
  const [ids, setIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const initText = view.kind === 'search' ? view.text ?? '' : '';
  const [text, setText] = useState(initText);
  const [debounced, setDebounced] = useState(initText);
  const [showFilter, setShowFilter] = useState(view.kind === 'search');
  const [filter, setFilter] = useState<Group>(presetFilter(view) ?? emptyGroup());
  const [healthTab, setHealthTab] = useState<string>(view.kind === 'health' ? view.sub ?? 'conflicts' : 'conflicts');
  const [historyRows, setHistoryRows] = useState<any[]>([]);

  const key = sectionKey(view);
  // a new search preset (e.g. "all tracks by …") must reset the page too
  const resetKey = view.kind === 'search' ? `search:${view.text ?? ''}:${JSON.stringify(view.filter ?? null)}` : key;
  const playlist = view.kind === 'playlist' ? playlists.find((p) => p.id === view.id) : null;
  const isStatic = playlist?.kind === 'static';
  const mode = ui.displayMode;
  const sort: SortKey[] = lookupSection(ui.sorts, view, []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 160);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    const t = view.kind === 'search' ? view.text ?? '' : '';
    setText(t);
    setDebounced(t);
    setShowFilter(view.kind === 'search');
    setFilter(presetFilter(view) ?? emptyGroup());
    if (view.kind === 'health' && view.sub) setHealthTab(view.sub);
  }, [resetKey, view.kind === 'health' ? view.sub : '']);

  const cleaned = useMemo(() => (showFilter ? cleanGroup(filter) : null), [filter, showFilter]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    (async () => {
      let r: number[] = [];
      if (view.kind === 'history') {
        const rows = await call('library.history', { limit: 500 });
        setHistoryRows(rows);
        r = rows.map((x: any) => x.file_id);
        if (debounced || cleaned || sort.length) {
          const allowed = new Set<number>(await call('library.query', { scope: { kind: 'ids', ids: [...new Set(r)] }, text: debounced, filter: cleaned }));
          r = r.filter((id) => allowed.has(id));
        }
      } else {
        const scope =
          view.kind === 'folder'
            ? view.path
              ? { kind: 'folder', path: view.path }
              : { kind: 'all' }
            : view.kind === 'playlist'
              ? { kind: 'playlist', id: view.id }
              : view.kind === 'health'
                ? { kind: healthTab }
                : { kind: 'all' };
        if (view.kind === 'search' && !debounced && !cleaned) r = [];
        else r = await call('library.query', { scope, text: debounced, filter: cleaned, sort });
      }
      if (live) {
        setIds(r);
        setLoading(false);
      }
    })().catch((e) => {
      useStore.getState().toast(String(e.message || e), 'error');
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [resetKey, debounced, JSON.stringify(cleaned), JSON.stringify(sort), libVersion, healthTab]);

  const totalDur = ids.reduce((a, id) => a + (getTrack(id)?.duration || 0), 0);
  const setSort = (s: SortKey[]) => setUi({ sorts: { ...ui.sorts, [key]: s } });
  const label = titleFor(view, playlists);

  const sortMenu = (e: React.MouseEvent) => {
    const items: MenuItem[] = [
      { label: view.kind === 'playlist' && isStatic ? 'Playlist order' : 'Folder order (default)', checked: sort.length === 0, run: () => setSort([]) },
      { separator: true },
      ...DISPLAY_FIELDS.filter((f) => f.sortField).map((f) => {
        const cur = sort.find((s) => s.field === f.sortField);
        const n = sort.indexOf(cur!);
        return {
          label: f.label,
          checked: !!cur,
          hint: cur ? (sort.length > 1 ? `${n + 1}${cur.desc ? '↓' : '↑'}` : cur.desc ? '↓' : '↑') : undefined,
          submenu: [
            { label: 'Sort ascending', run: () => setSort([{ field: f.sortField!, desc: false }]) },
            { label: 'Sort descending', run: () => setSort([{ field: f.sortField!, desc: true }]) },
            { separator: true },
            { label: 'Then by, ascending', disabled: !sort.length || !!cur, run: () => setSort([...sort, { field: f.sortField!, desc: false }]) },
            { label: 'Then by, descending', disabled: !sort.length || !!cur, run: () => setSort([...sort, { field: f.sortField!, desc: true }]) },
            ...(cur
              ? [
                  { separator: true },
                  { label: cur.desc ? 'Switch to ascending' : 'Switch to descending', run: () => setSort(sort.map((s) => (s === cur ? { ...s, desc: !s.desc } : s))) },
                  { label: 'Remove from sort', run: () => setSort(sort.filter((s) => s !== cur)) },
                ]
              : []),
          ],
        } as MenuItem;
      }),
    ];
    openMenu(e, items);
  };

  const sortLabel = sort.length ? sort.map((s) => fieldLabel(DISPLAY_FIELDS.find((f) => f.sortField === s.field)?.name ?? s.field) + (s.desc ? ' ↓' : ' ↑')).join(', ') : isStatic ? 'Playlist order' : 'Folder order';

  const moreMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: 'Play all next', icon: 'playnext', disabled: !ids.length, run: () => queueAdd(ids, true) },
      { label: 'Add all to queue', icon: 'queue', disabled: !ids.length, run: () => queueAdd(ids) },
      { label: 'Save as playlist…', icon: 'playlist', disabled: !ids.length, run: async () => {
        const n = await prompt('Save as playlist', 'Name', label, 'Save');
        if (n) await call('playlists.create', { name: n, kind: 'static', file_ids: ids });
      } },
      ...(cleaned || debounced
        ? [{ label: 'Save search as smart playlist…', icon: 'smart', run: () => {
            const items: any[] = cleaned ? [cleaned] : [];
            if (debounced) items.push({ field: 'any', cmp: 'contains', value: debounced });
            editSmartPlaylist(null, { filter: { op: 'and', items }, sort, limit: null });
          } } as MenuItem]
        : []),
      { separator: true },
      { label: `Edit metadata of all (${ids.length})…`, icon: 'edit', disabled: !ids.length, run: () => window.mothtune.openEditor(ids) },
      { label: 'Use copied image as cover for all', icon: 'image', disabled: !ids.length, run: () => applyClipboardCover(ids) },
      { label: 'Find lyrics online…', icon: 'lyrics', disabled: !ids.length, run: () => findLyrics(ids) },
      { label: 'Reset play counts…', icon: 'chart', disabled: !ids.length, run: () => resetPlayCounts(ids) },
      ...(playlist
        ? [
            { separator: true } as MenuItem,
            { label: 'Export as M3U8…', icon: 'upload', run: () => exportPlaylist(playlist, ids) },
            ...(playlist.kind === 'smart' ? [{ label: 'Edit rules…', icon: 'smart', run: () => editSmartPlaylist(playlist) } as MenuItem] : []),
            { label: 'Playlist options', icon: 'dots', run: () => playlistMenu(e, playlist) },
          ]
        : []),
      ...(view.kind === 'folder' ? [{ separator: true } as MenuItem, { label: 'Folder options', icon: 'folder', run: () => folderMenu(e, view.path) }] : []),
      ...(view.kind === 'history' ? [{ separator: true } as MenuItem, { label: 'Clear history', icon: 'trash', danger: true, run: async () => {
        if (await confirmDialog('Clear history', 'Clear the recently played list? Statistics are not affected.', 'Clear', true)) {
          await call('library.clearHistory');
          useStore.setState((s) => ({ libVersion: s.libVersion + 1 }));
        }
      } } as MenuItem] : []),
    ]);

  const count = loading ? 'Loading…' : `${plural(ids.length, 'track')}${totalDur ? ' · ' + fmtLong(totalDur) : ''}`;

  return (
    <div
      className={'page library-page' + (embedded ? ' embedded' : '')}
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        if ((e.target as HTMLElement).closest('input, textarea, select')) return;
        moreMenu(e);
      }}
    >
      {!embedded && playlist && (
        <div className="pl-head">
          <div className="pl-head-cover" onContextMenu={(e) => playlistMenu(e, playlist)} title="Right-click to change the cover" onDoubleClick={() => setPlaylistCover(playlist, 'file')}>
            <PlaylistCover p={playlist} size={132} />
          </div>
          <div className="pl-head-info">
            <span className="eyebrow">{playlist.kind === 'smart' ? 'Smart playlist · updates automatically' : 'Playlist'}</span>
            <h1>{playlist.name}</h1>
            {playlist.description && <p className="pl-desc">{playlist.description}</p>}
            <p className="muted">
              {count}
              {playlist.unresolved > 0 && (
                <>
                  {' · '}
                  <a className="link" onClick={() => reviewUnresolved(playlist)} title="Kept in the playlist; they appear once the track is in your library">
                    {playlist.unresolved} not in this library
                  </a>
                </>
              )}
            </p>
            <div className="head-actions">
              <button className="btn primary" disabled={!ids.length} onClick={() => playAll(ids, label, 'ordered')} title="Play in order (turns shuffle off)">
                <Icon name="play" size={15} /> Play
              </button>
              <button className="btn ghost" disabled={!ids.length} onClick={() => playAll(ids, label, 'shuffled')} title="Turn shuffle on and play">
                <Icon name="shuffle" size={15} /> Shuffle
              </button>
              <button className="icon-btn" title="More" onClick={moreMenu}>
                <Icon name="dots" />
              </button>
            </div>
          </div>
        </div>
      )}
      {!embedded && !playlist && (
        <div className="page-head">
          <div className="page-title">
            <h1 title={view.kind === 'folder' && view.path ? view.path : undefined}>{label}</h1>
            <p className="muted">
              {count}
              {view.kind === 'folder' && view.path && <span className="path-hint"> · {view.path}</span>}
            </p>
          </div>
          <div className="head-actions">
            <button className="btn primary" disabled={!ids.length} onClick={() => playAll(ids, label, 'ordered')} title="Play in order (turns shuffle off)">
              <Icon name="play" size={15} /> Play
            </button>
            <button className="btn ghost" disabled={!ids.length} onClick={() => playAll(ids, label, 'shuffled')} title="Turn shuffle on and play">
              <Icon name="shuffle" size={15} /> Shuffle
            </button>
            <button className="icon-btn" title="More" onClick={moreMenu}>
              <Icon name="dots" />
            </button>
          </div>
        </div>
      )}

      {view.kind === 'health' && (
        <div className="health-tabs">
          <Segmented value={healthTab} options={HEALTH_TABS.map((t) => ({ ...t, label: `${t.label} (${info?.counts?.[t.value] ?? 0})` }))} onChange={setHealthTab} />
          <p className="muted small">{healthHelp(healthTab)}</p>
          {healthTab === 'missing' && ids.length > 0 && (
            <button className="btn small danger" onClick={async () => {
              if (await confirmDialog('Forget missing files', `Remove ${ids.length} missing entries from the library? Play history and ratings stay in the statistics, and playlists remember the tracks: they come back if the files reappear in a monitored folder.`, 'Forget entries', true)) {
                await call('library.purge', { ids });
              }
            }}>
              Forget these entries…
            </button>
          )}
        </div>
      )}

      <div className="toolbar">
        <div className="searchbox">
          <Icon name="search" size={15} />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={view.kind === 'search' ? 'Search title, artist, genre, file name, any tag…' : `Filter ${label}`}
            autoFocus={view.kind === 'search'}
          />
          {text && (
            <button className="icon-btn small" onClick={() => setText('')}>
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
        <button className={'btn ghost' + (showFilter ? ' on' : '')} onClick={() => setShowFilter(!showFilter)} title="Advanced conditions">
          <Icon name="filter" size={15} /> Conditions
        </button>
        <span className="grow" />
        <button className="btn ghost" onClick={sortMenu} title="Sort">
          <Icon name="sort" size={15} /> {sortLabel}
        </button>
        <DisplayModeSwitch />
      </div>
      {showFilter && (
        <div className="filter-panel">
          <ConditionBuilder value={filter} onChange={setFilter} />
        </div>
      )}
      <TrackView
        ids={ids}
        mode={mode}
        sourceLabel={label}
        sort={sort}
        onSort={setSort}
        onReorder={isStatic && !sort.length && !debounced && !cleaned ? (pos, to) => call('playlists.move', { id: view.kind === 'playlist' ? view.id : 0, positions: pos, to }) : undefined}
        onDropFiles={isStatic ? (fids, at) => call('playlists.add', { id: (view as any).id, file_ids: fids, at }) : undefined}
        onDelete={isStatic && !debounced && !cleaned && !sort.length ? (pos) => call('playlists.remove', { id: (view as any).id, positions: pos }) : undefined}
        extraMenu={
          isStatic && !debounced && !cleaned && !sort.length
            ? (pos) => [{ label: pos.length > 1 ? `Remove ${pos.length} from playlist` : 'Remove from playlist', icon: 'x', run: () => call('playlists.remove', { id: (view as any).id, positions: pos }) }]
            : undefined
        }
        empty={emptyText(view, loading, !!(debounced || cleaned), info)}
      />
    </div>
  );
}

function emptyText(v: View, loading: boolean, filtered: boolean, info: any) {
  if (loading) return '';
  if (filtered) return 'No tracks match.';
  if (v.kind === 'search') return 'Type to search across every tag, or open Conditions for advanced filters (format, bitrate, sample rate, plays, rating…).';
  if (v.kind === 'folder' && !info?.roots?.length) return 'Add a music folder (Folders → +) to build your library.';
  if (v.kind === 'playlist') return 'This playlist is empty. Drag tracks onto “Playlists” in the sidebar, or use “Add to playlist”.';
  if (v.kind === 'history') return 'Tracks you play appear here.';
  if (v.kind === 'health') return 'Nothing to report here.';
  return 'No tracks.';
}

function healthHelp(tab: string) {
  switch (tab) {
    case 'conflicts':
      return 'These files share a UUID with another file. Nothing is merged: each file keeps its own library entry. Fix the UUID tag (Edit metadata) to resolve the conflict.';
    case 'missing':
      return 'Files that disappeared from a monitored folder. Their ratings and play history are kept, and they are restored automatically if they reappear (also when moved inside your folders).';
    case 'offline':
      return 'Files on a drive or folder that is currently unavailable (for example an unplugged disk). They come back automatically.';
    case 'unreadable':
      return 'Files that could not be decoded or whose tags could not be read.';
    case 'no_uuid':
      return 'Files without a valid UUID in the configured UUID tag. They play and count plays normally; their statistics are tied to the file.';
  }
  return '';
}

export { fetchTracks };
