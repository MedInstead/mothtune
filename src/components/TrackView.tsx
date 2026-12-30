// Virtualised track display in three modes (grid / hybrid / list) with
// selection, context menu, drag & drop and sortable/resizable list columns.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { artUrl } from '../lib/api';
import { DisplayMode, SortKey, useStore } from '../lib/store';
import { getTrack, request, Track, useTrackCache } from '../lib/tracks';
import { Area, DISPLAY_FIELDS, fieldLabel, fieldRaw, fieldText, styleFor } from '../lib/meta';
import { openEditor, playAll, playFrom, rate, trackMenu } from '../lib/actions';
import { Icon } from './Icon';
import { MenuItem, openMenu, Stars } from './ui';

export const DRAG_MIME = 'application/x-mothtune-tracks';

interface Props {
  ids: number[];
  mode: DisplayMode;
  sourceLabel: string;
  sort?: SortKey[];
  onSort?: (s: SortKey[]) => void;
  onReorder?: (positions: number[], to: number) => void;
  onDropFiles?: (ids: number[], at: number) => void;
  onDelete?: (positions: number[]) => void;
  extraMenu?: (positions: number[]) => MenuItem[];
  empty?: React.ReactNode;
  header?: React.ReactNode;
}

export function Cover({ id, size, className = '' }: { id: number | null | undefined; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const t = getTrack(id ?? null);
  useEffect(() => setFailed(false), [id]);
  const v = t ? `?v=${t.size}-${t.pictures}` : '';
  return (
    <div className={'cover ' + className} style={size ? { width: size, height: size } : undefined}>
      {id && !failed ? (
        <img src={artUrl(id, 'thumb') + v} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} alt="" />
      ) : (
        <div className="cover-empty">
          <Icon name="disc" size={size ? Math.max(16, size * 0.36) : 28} />
        </div>
      )}
    </div>
  );
}

function MetaLines({ t, lines, area }: { t: Track | undefined; lines: string[][]; area: Area }) {
  const p = useStore((s) => s.ui.presentation);
  if (!t) return <div className="meta-lines"><div className="skeleton" /></div>;
  return (
    <div className="meta-lines">
      {lines.map((line, i) => {
        const parts = line.map((f) => ({ f, text: fieldText(t, f) })).filter((x) => x.text);
        if (!parts.length) return <div key={i} className="meta-line empty" />;
        return (
          <div key={i} className="meta-line">
            {parts.map((x, j) => (
              <span key={x.f}>
                {j > 0 && <span className="meta-sep">{p.separator}</span>}
                <span className={'mf mf-' + x.f} style={styleFor(p, area, x.f)} data-field={x.f} data-value={fieldRaw(t, x.f)}>
                  {x.text}
                </span>
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

export function TrackView(props: Props) {
  const { ids, mode } = props;
  useTrackCache();
  const ui = useStore((s) => s.ui);
  const playing = useStore((s) => s.player?.file_id);
  const isPlaying = useStore((s) => s.player?.playing);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [width, setWidth] = useState(800);

  // keep selection valid when the list changes
  useEffect(() => {
    setSel(new Set());
    setAnchor(null);
  }, [ids]);
  useEffect(() => {
    useStore.setState({ selection: [...sel].map((i) => ids[i]).filter((x) => x != null) });
  }, [sel, ids]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const { cols, itemW, gap, rowH } = useLayout(mode, width);
  const rowCount = Math.ceil(ids.length / cols);

  const virt = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: 8,
  });
  useEffect(() => virt.measure(), [rowH, cols]);

  const items = virt.getVirtualItems();
  // fetch rows that are about to be visible
  useEffect(() => {
    if (!items.length) return;
    const from = items[0].index * cols;
    const to = Math.min(ids.length, (items[items.length - 1].index + 1) * cols + cols * 4);
    request(ids.slice(from, to));
  });

  const select = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchor != null) {
      const [a, b] = anchor < i ? [anchor, i] : [i, anchor];
      const s = new Set(e.ctrlKey || e.metaKey ? sel : []);
      for (let k = a; k <= b; k++) s.add(k);
      setSel(s);
    } else if (e.ctrlKey || e.metaKey) {
      const s = new Set(sel);
      s.has(i) ? s.delete(i) : s.add(i);
      setSel(s);
      setAnchor(i);
    } else {
      setSel(new Set([i]));
      setAnchor(i);
    }
  };

  const positions = () => [...sel].sort((a, b) => a - b);
  const selectedIds = () => positions().map((p) => ids[p]);

  // Double-clicking one of several selected tracks plays the selection. The
  // first click of the double-click narrows the selection to one track, so
  // the selection is remembered when that click starts.
  const pressSel = useRef<Set<number> | null>(null);
  /** Double-click / Enter: several selected tracks → a fresh queue of just
   *  those; one track → the whole list, starting with it. */
  const activate = (i: number, multi: Set<number> | null) => {
    if (multi && multi.size > 1 && multi.has(i)) {
      const pos = [...multi].sort((a, b) => a - b);
      setSel(new Set(multi));
      playAll(pos.map((p) => ids[p]), `${pos.length} selected tracks`, 'auto');
    } else playFrom(ids, i, props.sourceLabel);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSel(new Set(ids.map((_, i) => i)));
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e' && sel.size) {
      e.preventDefault();
      openEditor(selectedIds());
    } else if (e.key === 'Enter' && sel.size) {
      activate(positions()[0], sel);
    } else if (e.key === 'Delete' && sel.size && props.onDelete) {
      props.onDelete(positions());
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp' || (cols > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) && ids.length && !e.altKey && !e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      const cur = anchor ?? -1;
      const step = e.key === 'ArrowDown' ? cols : e.key === 'ArrowUp' ? -cols : e.key === 'ArrowRight' ? 1 : -1;
      const n = Math.max(0, Math.min(ids.length - 1, cur + step));
      if (e.shiftKey && anchor != null) {
        const s = new Set(sel);
        s.add(n);
        setSel(s);
      } else setSel(new Set([n]));
      setAnchor(n);
      virt.scrollToIndex(Math.floor(n / cols));
    } else if (e.key === 'Escape') setSel(new Set());
  };

  const onDragStart = (i: number, e: React.DragEvent) => {
    let pos = positions();
    if (!sel.has(i)) {
      pos = [i];
      setSel(new Set([i]));
    }
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ ids: pos.map((p) => ids[p]), positions: pos, from: props.sourceLabel }));
    e.dataTransfer.effectAllowed = 'copyMove';
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.textContent = pos.length > 1 ? `${pos.length} tracks` : fieldText(getTrack(ids[i]), 'title');
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, -10, -10);
    setTimeout(() => ghost.remove(), 0);
  };

  const canDrop = !!(props.onReorder || props.onDropFiles);
  const onDragOver = (i: number, e: React.DragEvent) => {
    if (!canDrop || !e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const after = cols > 1 ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
    setDropAt(i + (after ? 1 : 0));
  };
  const onDrop = (e: React.DragEvent) => {
    if (!canDrop || dropAt == null) return;
    e.preventDefault();
    const d = JSON.parse(e.dataTransfer.getData(DRAG_MIME) || '{}');
    if (d.from === props.sourceLabel && props.onReorder) props.onReorder(d.positions, dropAt);
    else props.onDropFiles?.(d.ids, dropAt);
    setDropAt(null);
  };

  const contextMenu = (i: number, e: React.MouseEvent) => {
    let pos = positions();
    if (!sel.has(i)) {
      pos = [i];
      setSel(new Set([i]));
      setAnchor(i);
    }
    // right-clicking a displayed tag (artist, genre …) offers "all tracks with it"
    const hit = (e.target as HTMLElement).closest('[data-field]') as HTMLElement | null;
    const tag = hit?.dataset.field && hit.dataset.value ? { field: hit.dataset.field, text: hit.dataset.value } : undefined;
    trackMenu(e, pos.map((p) => ids[p]), { extra: props.extraMenu?.(pos), tag, list: { ids, index: pos[0], label: props.sourceLabel } });
  };

  const common = (i: number) => ({
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button === 0 && e.detail === 1) pressSel.current = !e.ctrlKey && !e.shiftKey && !e.metaKey ? new Set(sel) : null;
      if (e.button === 0 && !(sel.has(i) && !e.ctrlKey && !e.shiftKey)) select(i, e);
    },
    onClick: (e: React.MouseEvent) => {
      if (sel.has(i) && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
        setSel(new Set([i]));
        setAnchor(i);
      }
    },
    onDoubleClick: () => {
      activate(i, pressSel.current);
      pressSel.current = null;
    },
    onContextMenu: (e: React.MouseEvent) => contextMenu(i, e),
    draggable: true,
    onDragStart: (e: React.DragEvent) => onDragStart(i, e),
    onDragOver: (e: React.DragEvent) => onDragOver(i, e),
    onDrop,
  });

  const cls = (i: number, t: Track | undefined) =>
    (sel.has(i) ? ' selected' : '') +
    (t && t.id === playing ? ' playing' + (isPlaying ? ' active' : '') : '') +
    (t && t.status !== 0 ? ' unavailable' : '') +
    (dropAt === i ? ' drop-before' : '') +
    (dropAt === i + 1 && (i === ids.length - 1 || cols > 1) ? ' drop-after' : '');

  return (
    <div className={'trackview mode-' + mode} onKeyDown={onKey} tabIndex={0} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropAt(null)}>
      {mode === 'list' && <ListHeader sort={props.sort} onSort={props.onSort} />}
      <div className="trackview-scroll" ref={scrollRef} onDragOver={(e) => canDrop && e.dataTransfer.types.includes(DRAG_MIME) && e.preventDefault()} onDrop={onDrop}>
        {props.header}
        {ids.length === 0 && <div className="empty-state">{props.empty ?? 'Nothing here yet.'}</div>}
        <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
          {items.map((row) => {
            if (mode === 'grid') {
              return (
                <div key={row.key} className="grid-row" style={{ transform: `translateY(${row.start}px)`, height: rowH, gap }}>
                  {Array.from({ length: cols }, (_, c) => {
                    const i = row.index * cols + c;
                    if (i >= ids.length) return null;
                    const t = getTrack(ids[i]);
                    return (
                      <div key={i} className={'card' + cls(i, t)} style={{ width: itemW }} {...common(i)}>
                        <div className="card-art">
                          <Cover id={ids[i]} />
                          <button
                            className="card-play"
                            onClick={(e) => {
                              e.stopPropagation();
                              playFrom(ids, i, props.sourceLabel);
                            }}
                            title="Play"
                          >
                            <Icon name="play" size={18} />
                          </button>
                        </div>
                        <MetaLines t={t} lines={ui.presentation.grid} area="grid" />
                      </div>
                    );
                  })}
                </div>
              );
            }
            if (mode === 'hybrid') {
              // several compact tracks per line (the "hybrid" of grid and list)
              return (
                <div key={row.key} className="hrow-line" style={{ transform: `translateY(${row.start}px)`, height: rowH, gap }}>
                  {Array.from({ length: cols }, (_, c) => {
                    const i = row.index * cols + c;
                    if (i >= ids.length) return null;
                    const t = getTrack(ids[i]);
                    return (
                      <div key={i} className={'hrow' + cls(i, t)} style={{ width: itemW, height: rowH - 4 }} {...common(i)}>
                        <Cover id={ids[i]} size={Math.min(54, rowH - 16)} />
                        <MetaLines t={t} lines={ui.presentation.hybrid} area="hybrid" />
                        <div className="hrow-right">
                          {ui.ratingsEnabled && t && <Stars value={t.rating} onChange={(v) => rate([t.id], v)} size={12} />}
                          <span className="mf-duration" style={styleFor(ui.presentation, 'hybrid', 'duration')}>
                            {fieldText(t, 'duration')}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            }
            const i = row.index;
            const t = getTrack(ids[i]);
            return (
              <div key={row.key} className={'lrow' + cls(i, t)} style={{ transform: `translateY(${row.start}px)`, height: rowH }} {...common(i)}>
                {ui.presentation.list.map((c) => (
                  <div
                    key={c.field}
                    className={'cell cell-' + c.field + (DISPLAY_FIELDS.find((f) => f.name === c.field)?.align === 'right' ? ' right' : '')}
                    style={{ width: c.width, ...styleFor(ui.presentation, 'list', c.field) }}
                    data-field={c.field}
                    data-value={c.field === 'rating' || c.field === 'tracknumber' ? undefined : fieldRaw(t, c.field) || undefined}
                  >
                    {c.field === 'rating' && ui.ratingsEnabled ? (
                      t && <Stars value={t.rating} onChange={(v) => rate([t.id], v)} size={12} />
                    ) : c.field === 'tracknumber' && t && t.id === playing ? (
                      <span className={'eq-anim' + (isPlaying ? ' on' : '')}>
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      fieldText(t, c.field)
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ListHeader({ sort, onSort }: { sort?: SortKey[]; onSort?: (s: SortKey[]) => void }) {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const cols = ui.presentation.list;
  const resize = (idx: number, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = cols[idx].width;
    const move = (ev: PointerEvent) => {
      const w = Math.max(36, startW + ev.clientX - startX);
      const next = cols.map((c, i) => (i === idx ? { ...c, width: w } : c));
      setUi({ presentation: { ...ui.presentation, list: next } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const headerMenu = (e: React.MouseEvent) => {
    const present = new Set(cols.map((c) => c.field));
    openMenu(
      e,
      DISPLAY_FIELDS.map((f) => ({
        label: f.label,
        checked: present.has(f.name),
        run: () => {
          const next = present.has(f.name) ? cols.filter((c) => c.field !== f.name) : [...cols, { field: f.name, width: 120 }];
          setUi({ presentation: { ...ui.presentation, list: next } });
        },
      })),
    );
  };
  return (
    <div className="lhead" onContextMenu={headerMenu} title="Right-click to choose columns">
      {cols.map((c, idx) => {
        const def = DISPLAY_FIELDS.find((f) => f.name === c.field);
        const sf = def?.sortField ?? (c.field.startsWith('tag:') ? c.field : undefined);
        const s = sort?.find((k) => k.field === sf);
        const prio = sort && s ? sort.indexOf(s) : -1;
        return (
          <div
            key={c.field}
            className={'cell' + (def?.align === 'right' ? ' right' : '') + (s ? ' sorted' : '')}
            style={{ width: c.width }}
            onClick={(e) => {
              if (!sf || !onSort) return;
              const cur = sort ?? [];
              // shift-click adds a secondary sort key
              if (e.shiftKey) {
                if (s) onSort(cur.map((k) => (k.field === sf ? { ...k, desc: !k.desc } : k)));
                else onSort([...cur, { field: sf, desc: false }]);
              } else if (s && cur.length === 1) {
                onSort(s.desc ? [] : [{ field: sf, desc: true }]);
              } else onSort([{ field: sf, desc: false }]);
            }}
          >
            <span>{fieldLabel(c.field)}</span>
            {s && (
              <span className="sort-ind">
                <Icon name={s.desc ? 'down' : 'up'} size={11} />
                {sort!.length > 1 ? prio + 1 : ''}
              </span>
            )}
            <span className="col-resize" onPointerDown={(e) => resize(idx, e)} onClick={(e) => e.stopPropagation()} />
          </div>
        );
      })}
    </div>
  );
}

export function useDisplayIds(ids: number[]) {
  return useMemo(() => ids, [ids]);
}

const PAD = 48; // .trackview-scroll horizontal padding (24 px each side)
const MIN_GAP = 14;

/**
 * Columns and sizes for grid / hybrid / list. Rows always use the full width:
 * in grid mode leftover space is spread between the cards (or the cards grow,
 * per Settings), so there is never an empty strip on one side.
 */
export function useLayout(mode: DisplayMode, width: number, opts: { lines?: number; minItem?: number } = {}) {
  const ui = useStore((s) => s.ui);
  const avail = Math.max(120, width - PAD);
  if (mode === 'grid') {
    const cardW = opts.minItem ?? ui.gridSize;
    const cols = Math.max(1, Math.floor((avail + MIN_GAP) / (cardW + MIN_GAP)));
    let itemW = cardW;
    let gap = MIN_GAP;
    if (ui.gridSpacing === 'stretch' || cols === 1) {
      gap = cols === 1 ? 0 : 18;
      itemW = cols === 1 ? Math.min(avail, cardW * 1.5) : (avail - gap * (cols - 1)) / cols;
    } else {
      gap = (avail - cols * cardW) / (cols - 1);
    }
    const lines = Math.max(1, opts.lines ?? ui.presentation.grid.length);
    return { cols, itemW: Math.floor(itemW * 100) / 100, gap, rowH: Math.round(itemW + 26 + 18 * lines) };
  }
  if (mode === 'hybrid') {
    const gap = 12;
    const minW = Math.max(200, ui.hybridMinWidth);
    const fit = Math.max(1, Math.floor((avail + gap) / (Math.min(minW, 260) + gap)));
    const cols = ui.hybridColumns > 0 ? Math.max(1, Math.min(ui.hybridColumns, fit)) : Math.max(1, Math.floor((avail + gap) / (minW + gap)));
    const lines = Math.max(1, opts.lines ?? ui.presentation.hybrid.length);
    return { cols, itemW: Math.floor(((avail - gap * (cols - 1)) / cols) * 100) / 100, gap, rowH: Math.max(64, 18 * lines + 22) };
  }
  return { cols: 1, itemW: avail, gap: 0, rowH: 32 };
}
