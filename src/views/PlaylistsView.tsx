// All playlists as one page: grid / hybrid / list (the global display mode),
// with covers, filtering, sorting and drag-to-reorder.
import { useEffect, useMemo, useRef, useState } from 'react';
import { call } from '../lib/api';
import { useStore } from '../lib/store';
import { fmtDate, fmtLong, plural } from '../lib/format';
import { addToPlaylist, importPlaylists, newPlaylistMenu, playlistMenu, playPlaylist, deletePlaylist } from '../lib/actions';
import { naturalCompare } from '../lib/sortkey';
import { Icon } from '../components/Icon';
import { openMenu } from '../components/ui';
import { DRAG_MIME, useLayout } from '../components/TrackView';
import { PlaylistCover, usePlaylistSummary } from '../components/PlaylistCover';
import { DisplayModeSwitch } from '../components/DisplayModeSwitch';
import { editSmartPlaylist } from './SmartEditor';

const PL_DRAG = 'application/x-mothtune-playlist';

const SORTS = [
  { value: 'custom', label: 'Custom order' },
  { value: 'name', label: 'Name' },
  { value: 'created', label: 'Date created' },
  { value: 'tracks', label: 'Number of tracks' },
  { value: 'duration', label: 'Duration' },
] as const;

function Stats({ p }: { p: any }) {
  // smart playlists: the count comes from running their rules
  const sum = usePlaylistSummary(p.id);
  const count = sum?.count ?? p.count;
  const dur = sum?.duration ?? p.duration;
  return (
    <>
      {plural(count, 'track')}
      {dur ? ' · ' + fmtLong(dur) : ''}
    </>
  );
}

export function PlaylistsView() {
  const playlists = useStore((s) => s.playlists);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const navigate = useStore((s) => s.navigate);
  const mode = ui.displayMode;
  const [text, setText] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ id: number; after: boolean } | null>(null);
  const [dropTracks, setDropTracks] = useState<number | null>(null);
  const [width, setWidth] = useState(800);
  const box = useRef<HTMLDivElement>(null);
  const openTimer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(openTimer.current), []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const sort = ui.playlistsSort;
  const list = useMemo(() => {
    const q = text.trim().toLowerCase();
    const l = playlists.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q));
    switch (sort) {
      case 'name':
        return [...l].sort((a, b) => naturalCompare(a.name, b.name));
      case 'created':
        return [...l].sort((a, b) => b.created_at - a.created_at);
      case 'tracks':
        return [...l].sort((a, b) => b.count - a.count);
      case 'duration':
        return [...l].sort((a, b) => b.duration - a.duration);
      default:
        return l;
    }
  }, [playlists, text, sort]);

  const canReorder = sort === 'custom' && !text;
  const { cols, itemW, gap } = useLayout(mode, width, { lines: 2, minItem: Math.max(150, ui.gridSize) });

  const reorder = (moving: number, target: number, after: boolean) => {
    if (moving === target) return;
    const ids = playlists.map((p) => p.id).filter((id) => id !== moving);
    const i = ids.indexOf(target);
    ids.splice(after ? i + 1 : i, 0, moving);
    useStore.setState({ playlists: ids.map((id) => playlists.find((p) => p.id === id)!) });
    call('playlists.reorder', { ids });
  };

  const itemProps = (p: any) => ({
    key: p.id,
    className:
      (sel === p.id ? ' selected' : '') +
      (dragId === p.id ? ' dragging' : '') +
      (dropAt && dropAt.id === p.id ? (dropAt.after ? ' drop-after' : ' drop-before') : '') +
      (dropTracks === p.id ? ' drop-into' : ''),
    // click opens the playlist, double-click plays it (a fresh queue with the
    // current shuffle setting); opening waits a moment so a double-click
    // doesn't leave the page first
    onClick: (e: React.MouseEvent) => {
      setSel(p.id);
      if (e.detail !== 1 || e.ctrlKey || e.shiftKey) return;
      window.clearTimeout(openTimer.current);
      openTimer.current = window.setTimeout(() => navigate({ kind: 'playlist', id: p.id }), 260);
    },
    onDoubleClick: () => {
      window.clearTimeout(openTimer.current);
      playPlaylist(p, 'auto');
    },
    onContextMenu: (e: React.MouseEvent) => {
      setSel(p.id);
      playlistMenu(e, p);
    },
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      setDragId(p.id);
      e.dataTransfer.setData(PL_DRAG, String(p.id));
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragEnd: () => {
      setDragId(null);
      setDropAt(null);
    },
    onDragOver: (e: React.DragEvent) => {
      const types = e.dataTransfer.types;
      if (types.includes(PL_DRAG) && canReorder) {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const after = cols > 1 ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
        setDropAt({ id: p.id, after });
      } else if (types.includes(DRAG_MIME) && p.kind === 'static') {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropTracks(p.id);
      }
    },
    onDragLeave: () => {
      setDropAt(null);
      setDropTracks(null);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropAt(null);
      setDropTracks(null);
      const moving = Number(e.dataTransfer.getData(PL_DRAG));
      if (moving && canReorder) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        reorder(moving, p.id, cols > 1 ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2);
      }
      const d = JSON.parse(e.dataTransfer.getData(DRAG_MIME) || '{}');
      if (d.ids?.length && p.kind === 'static') addToPlaylist(p.id, d.ids);
    },
  });

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const i = list.findIndex((p) => p.id === sel);
    const move = (d: number) => {
      e.preventDefault();
      const n = list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + d))];
      if (n) {
        setSel(n.id);
        box.current?.querySelector(`[data-pl="${n.id}"]`)?.scrollIntoView({ block: 'nearest' });
      }
    };
    if (e.key === 'ArrowDown') move(cols);
    else if (e.key === 'ArrowUp') move(-cols);
    else if (e.key === 'ArrowRight' && cols > 1) move(1);
    else if (e.key === 'ArrowLeft' && cols > 1) move(-1);
    else if (e.key === 'Enter' && i >= 0) navigate({ kind: 'playlist', id: list[i].id });
    else if (e.key === ' ' && i >= 0) {
      e.preventDefault();
      playPlaylist(list[i]);
    } else if (e.key === 'Delete' && i >= 0) deletePlaylist(list[i]);
  };

  const playBtn = (p: any) => (
    <button
      className="card-play"
      title="Play"
      onClick={(e) => {
        e.stopPropagation();
        playPlaylist(p);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Icon name="play" size={18} />
    </button>
  );

  return (
    <div
      className="page playlists-page"
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        if ((e.target as HTMLElement).closest('input, textarea, select')) return;
        newPlaylistMenu(e);
      }}
    >
      <div className="page-head">
        <div className="page-title">
          <h1>Playlists</h1>
          <p className="muted">
            {plural(playlists.length, 'playlist')}
            {playlists.some((p) => p.kind === 'smart') && ` · ${playlists.filter((p) => p.kind === 'smart').length} smart`}
          </p>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={(e) => newPlaylistMenu(e)}>
            <Icon name="plus" size={15} /> New
          </button>
          <button className="btn ghost" onClick={() => editSmartPlaylist(null)}>
            <Icon name="smart" size={15} /> Smart playlist
          </button>
          <button className="icon-btn" title="Import M3U / M3U8" onClick={() => importPlaylists()}>
            <Icon name="download" />
          </button>
        </div>
      </div>
      <div className="toolbar">
        <div className="searchbox">
          <Icon name="search" size={15} />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter playlists" />
          {text && (
            <button className="icon-btn small" onClick={() => setText('')}>
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
        <span className="grow" />
        <button
          className="btn ghost"
          title="Sort playlists"
          onClick={(e) => openMenu(e, SORTS.map((s) => ({ label: s.label, checked: sort === s.value, run: () => setUi({ playlistsSort: s.value }) })))}
        >
          <Icon name="sort" size={15} /> {SORTS.find((s) => s.value === sort)?.label}
        </button>
        <DisplayModeSwitch />
      </div>

      <div className="pl-scroll" ref={box} tabIndex={0} onKeyDown={onKey} onClick={(e) => e.target === e.currentTarget && setSel(null)}>
        {!playlists.length ? (
          <div className="empty-state">
            <Icon name="playlist" size={40} />
            <p>No playlists yet.</p>
            <p className="muted small">Create one with “New”, drop tracks on “Playlists” in the sidebar, or import an M3U file.</p>
          </div>
        ) : !list.length ? (
          <div className="empty-state">
            <p className="muted">No playlists match “{text}”.</p>
          </div>
        ) : mode === 'grid' ? (
          <div className="pl-grid" style={{ gridTemplateColumns: `repeat(${cols}, ${itemW}px)`, columnGap: gap, rowGap: Math.min(18, Math.max(8, gap)) }}>
            {list.map((p) => {
              const { key, className, ...rest } = itemProps(p);
              return (
                <div key={key} data-pl={p.id} className={'card pl-card' + className} {...rest}>
                  <div className="card-art">
                    <PlaylistCover p={p} iconSize={Math.max(28, itemW * 0.26)} />
                    {playBtn(p)}
                  </div>
                  <div className="meta-lines">
                    <div className="meta-line">
                      <span className="mf mf-title">{p.name}</span>
                    </div>
                    <div className="meta-line muted">
                      <span className="mf">
                        {p.kind === 'smart' && <Icon name="smart" size={11} />} <Stats p={p} />
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : mode === 'hybrid' ? (
          <div className="pl-hybrid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap }}>
            {list.map((p) => {
              const { key, className, ...rest } = itemProps(p);
              return (
                <div key={key} data-pl={p.id} className={'hrow pl-hrow' + className} {...rest}>
                  <div className="card-art small">
                    <PlaylistCover p={p} size={56} />
                    {playBtn(p)}
                  </div>
                  <div className="meta-lines">
                    <div className="meta-line">
                      <span className="mf mf-title">{p.name}</span>
                    </div>
                    <div className="meta-line muted">
                      <span className="mf">
                        <Stats p={p} />
                      </span>
                    </div>
                    {(p.description || p.kind === 'smart') && (
                      <div className="meta-line muted small">
                        <span className="mf">{p.description || 'Smart playlist · updates automatically'}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="pl-list">
            <div className="pl-list-head">
              <span />
              <span>Name</span>
              <span className="pl-col-type">Type</span>
              <span className="pl-col-tracks">Tracks</span>
              <span className="pl-col-created">Created</span>
            </div>
            {list.map((p) => {
              const { key, className, ...rest } = itemProps(p);
              return (
                <div key={key} data-pl={p.id} className={'lrow pl-lrow' + className} {...rest}>
                  <PlaylistCover p={p} size={28} />
                  <span className="pl-name">
                    <span className="pl-name-main">{p.name}</span>
                    {p.description && <span className="muted pl-name-desc">{p.description}</span>}
                  </span>
                  <span className="muted pl-col-type">
                    {p.kind === 'smart' ? (
                      <>
                        <Icon name="smart" size={12} /> Smart
                      </>
                    ) : (
                      'Playlist'
                    )}
                  </span>
                  <span className="muted pl-col-tracks">
                    <Stats p={p} />
                  </span>
                  <span className="muted pl-col-created">{fmtDate(p.created_at)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
