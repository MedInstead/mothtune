import { useEffect, useState } from 'react';
import { call } from '../lib/api';
import { useStore } from '../lib/store';
import { fetchTracks, getTrack, request, useTrackCache } from '../lib/tracks';
import { fieldText } from '../lib/meta';
import { fmtDate, fmtLong, plural } from '../lib/format';
import { queueMenu, trackMenu } from '../lib/actions';
import { Cover, DRAG_MIME } from '../components/TrackView';
import { Icon } from '../components/Icon';
import { confirmDialog, prompt, Segmented } from '../components/ui';

export interface QueueData {
  entries: { id: number; file_id: number; played: boolean; current: boolean }[];
  source_label: string;
  source_upcoming: { id: number; file_id: number }[];
  source_total: number;
  source_current: number | null;
  shuffle: boolean;
  repeat: string;
  end: string;
}

export function useQueue(): QueueData | null {
  const v = useStore((s) => s.queueVersion);
  const fileId = useStore((s) => s.player?.file_id);
  const [q, setQ] = useState<QueueData | null>(null);
  useEffect(() => {
    let live = true;
    call('queue.get').then((d) => live && setQ(d));
    return () => {
      live = false;
    };
  }, [v, fileId]);
  return q;
}

export function QueueList({ q, compact }: { q: QueueData; compact?: boolean }) {
  useTrackCache();
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const entries = q.entries;
  const player = useStore((s) => s.player);
  const nowSource = player?.origin === 'source' && player.file_id ? player.file_id : null;
  useEffect(() => request([...(nowSource ? [nowSource] : []), ...entries.map((e) => e.file_id), ...q.source_upcoming.slice(0, 50).map((e) => e.file_id)]), [q, nowSource]);

  const remove = (ids: number[]) => call('queue.remove', { ids });
  const click = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchor != null) {
      const s = new Set<number>();
      for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) s.add(entries[k].id);
      setSel(s);
    } else if (e.ctrlKey || e.metaKey) {
      const s = new Set(sel);
      s.has(entries[i].id) ? s.delete(entries[i].id) : s.add(entries[i].id);
      setSel(s);
      setAnchor(i);
    } else {
      setSel(new Set([entries[i].id]));
      setAnchor(i);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const at = dropAt ?? entries.length;
    setDropAt(null);
    const qd = e.dataTransfer.getData('application/x-mothtune-queue');
    if (qd) {
      call('queue.move', { ids: JSON.parse(qd), to: at });
      return;
    }
    const d = JSON.parse(e.dataTransfer.getData(DRAG_MIME) || '{}');
    if (d.ids?.length) {
      // insert library tracks at the drop position
      call('queue.add', { file_ids: d.ids, next: false }).then((newIds: number[]) => call('queue.move', { ids: newIds, to: at }));
    }
  };

  const total = entries.reduce((a, e) => a + (getTrack(e.file_id)?.duration || 0), 0);

  return (
    <div
      className={'queue-list' + (compact ? ' compact' : '')}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Delete' && sel.size) {
          remove([...sel]);
          setSel(new Set());
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
          e.preventDefault();
          setSel(new Set(entries.map((x) => x.id)));
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_MIME) || e.dataTransfer.types.includes('application/x-mothtune-queue')) {
          e.preventDefault();
          if (!entries.length) setDropAt(0);
        }
      }}
      onDrop={onDrop}
    >
      {nowSource && (
        <>
          <div className="q-sub">
            <span>Now playing · from {q.source_label || 'source'}</span>
          </div>
          <div className="q-item current" onContextMenu={(ev) => trackMenu(ev, [nowSource])}>
            <span className="q-handle" />
            <Cover id={nowSource} size={compact ? 36 : 42} />
            <div className="q-text">
              <div className="q-title">{fieldText(getTrack(nowSource), 'title')}</div>
              <div className="q-artist">{fieldText(getTrack(nowSource), 'artist')}</div>
            </div>
            <span className="q-dur">{fieldText(getTrack(nowSource), 'duration')}</span>
          </div>
        </>
      )}
      {entries.length > 0 && (compact || nowSource || sel.size > 0) && (
        <div className="q-sub">
          <span>
            Queue · {plural(entries.length, 'track')} · {fmtLong(total)}
          </span>
          {sel.size > 0 && (
            <button className="btn small ghost" onClick={() => { remove([...sel]); setSel(new Set()); }}>
              Remove {sel.size}
            </button>
          )}
        </div>
      )}
      {entries.length === 0 && <div className="q-empty">Your queue is empty. Double-click a track, folder or playlist to start one, or use “Play next” / “Add to queue”, or drag tracks here.</div>}
      {entries.map((e, i) => {
        const t = getTrack(e.file_id);
        return (
          <div
            key={e.id}
            className={'q-item' + (e.current ? ' current' : '') + (e.played ? ' played' : '') + (sel.has(e.id) ? ' selected' : '') + (dropAt === i ? ' drop-before' : '') + (dropAt === i + 1 && i === entries.length - 1 ? ' drop-after' : '')}
            onClick={(ev) => click(i, ev)}
            onDoubleClick={() => call('player.playEntry', { origin: 'queue', id: e.id })}
            onContextMenu={(ev) => {
              const ids = sel.has(e.id) ? [...sel] : [e.id];
              const files = entries.filter((x) => ids.includes(x.id)).map((x) => x.file_id);
              trackMenu(ev, files, {
                play: () => call('player.playEntry', { origin: 'queue', id: e.id }),
                extra: [{ label: ids.length > 1 ? `Remove ${ids.length} from queue` : 'Remove from queue', icon: 'x', run: () => remove(ids) }],
              });
            }}
            draggable
            onDragStart={(ev) => {
              const ids = sel.has(e.id) ? entries.filter((x) => sel.has(x.id)).map((x) => x.id) : [e.id];
              ev.dataTransfer.setData('application/x-mothtune-queue', JSON.stringify(ids));
              ev.dataTransfer.setData(DRAG_MIME, JSON.stringify({ ids: entries.filter((x) => ids.includes(x.id)).map((x) => x.file_id), positions: [], from: 'queue' }));
            }}
            onDragOver={(ev) => {
              ev.preventDefault();
              const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
              setDropAt(i + (ev.clientY > r.top + r.height / 2 ? 1 : 0));
            }}
          >
            <span className="q-handle">
              <Icon name="drag" size={14} />
            </span>
            <Cover id={e.file_id} size={compact ? 36 : 42} />
            <div className="q-text">
              <div className="q-title">{fieldText(t, 'title')}</div>
              <div className="q-artist">{fieldText(t, 'artist')}</div>
            </div>
            <span className="q-dur">{fieldText(t, 'duration')}</span>
            <button className="icon-btn small q-remove" onClick={(ev) => { ev.stopPropagation(); remove([e.id]); }} title="Remove from queue">
              <Icon name="x" size={14} />
            </button>
          </div>
        );
      })}
      {q.source_upcoming.length > 0 && (
        <>
          <div className="q-sub source">
            <span>
              Then from {q.source_label || 'source'} · {q.source_upcoming.length < q.source_total ? `${q.source_upcoming.length} upcoming` : ''}
            </span>
          </div>
          {q.source_upcoming.slice(0, compact ? 25 : 200).map((e) => {
            const t = getTrack(e.file_id);
            return (
              <div key={e.id} className="q-item upcoming" onDoubleClick={() => call('player.playEntry', { origin: 'source', id: e.id })} onContextMenu={(ev) => trackMenu(ev, [e.file_id], { play: () => call('player.playEntry', { origin: 'source', id: e.id }) })}>
                <span className="q-handle" />
                <Cover id={e.file_id} size={compact ? 36 : 42} />
                <div className="q-text">
                  <div className="q-title">{fieldText(t, 'title')}</div>
                  <div className="q-artist">{fieldText(t, 'artist')}</div>
                </div>
                <span className="q-dur">{fieldText(t, 'duration')}</span>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

const HELP = 'Play / double-click starts a new queue (the previous one is kept as the Latest session until the next new queue). Play next and Add to queue add to this one.';

export function QueueView() {
  const q = useQueue();
  const [sessions, setSessions] = useState<any[]>([]);
  const qv = useStore((s) => s.queueVersion);
  useEffect(() => {
    call('queue.sessions').then(setSessions);
  }, [qv]);
  // the covers of a session belong to tracks that may not be loaded yet
  useEffect(() => request(sessions.flatMap((s) => s.files.slice(0, 4))), [sessions]);
  useTrackCache();
  if (!q) return null;
  const length = q.entries.reduce((a, e) => a + (getTrack(e.file_id)?.duration || 0), 0);
  const setMode = (patch: any) => call('queue.setMode', patch).then((st) => useStore.setState({ player: { ...st, ts: Date.now() } }));
  return (
    <div
      className="page queue-page"
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        if ((e.target as HTMLElement).closest('input, textarea, select')) return;
        queueMenu(e);
      }}
    >
      <div className="page-head">
        <div>
          <h1>Queue</h1>
          <p className="muted">{q.entries.length ? `${plural(q.entries.length, 'track')} · ${fmtLong(length)}` : 'Empty'}</p>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={async () => {
            const name = await prompt('Save queue', 'Session name', new Date().toLocaleString(), 'Save');
            if (name) {
              await call('queue.saveSession', { name });
              useStore.getState().toast('Queue saved as a session', 'ok');
              call('queue.sessions').then(setSessions);
            }
          }} disabled={!q.entries.length}>
            Save as session
          </button>
          <button className="btn ghost" onClick={() => call('queue.clearPlayed')}>
            Clear played
          </button>
          <button className="btn ghost" onClick={() => call('queue.clear')} disabled={!q.entries.length}>
            Clear queue
          </button>
        </div>
      </div>
      <div className="queue-modes">
        <label>
          <span>Shuffle</span>
          <Segmented value={q.shuffle ? 'on' : 'off'} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} onChange={(v) => setMode({ shuffle: v === 'on' })} />
        </label>
        <label>
          <span>Repeat</span>
          <Segmented
            value={q.repeat as any}
            options={[
              { value: 'off', label: 'Play queue once' },
              { value: 'queue', label: 'Repeat queue' },
              { value: 'track', label: 'Repeat track' },
            ]}
            onChange={(v) => setMode({ repeat: v })}
          />
        </label>
      </div>
      <div className="queue-columns">
        <QueueList q={q} />
        <aside className="sessions">
          <h3>Sessions</h3>
          {sessions.length === 0 && <p className="muted small">The queue you last replaced appears here as the Latest session. Queues you save stay here until you delete them.</p>}
          {sessions.map((s) => (
            <div key={s.id} className="session">
              <div className="session-covers">
                {s.files.slice(0, 4).map((f: number, k: number) => (
                  <Cover key={k} id={f} size={s.files.length > 1 ? 23 : 48} />
                ))}
              </div>
              <div className="session-text">
                <div className="session-name">{s.saved ? s.name || 'Session' : 'Latest session'}</div>
                <small>
                  {plural(s.count, 'track')} · {fmtDate(s.created_at, true)}
                </small>
                {!s.saved && <small>Replaced by the next new queue</small>}
              </div>
              <div className="session-actions">
                <button className="btn small" title="Replace the queue with this session" onClick={() => call('queue.restoreSession', { id: s.id })}>
                  Restore
                </button>
                <button className="icon-btn small" title="Append to the queue" onClick={() => call('queue.restoreSession', { id: s.id, append: true })}>
                  <Icon name="plus" size={14} />
                </button>
                {!s.saved && (
                  <button className="icon-btn small" title="Keep this session permanently" onClick={async () => {
                    const name = await prompt('Keep session', 'Session name', new Date(s.created_at * 1000).toLocaleString(), 'Save');
                    if (name) {
                      await call('queue.saveSession', { id: s.id, name });
                      useStore.getState().toast('Session saved', 'ok');
                      call('queue.sessions').then(setSessions);
                    }
                  }}>
                    <Icon name="save" size={14} />
                  </button>
                )}
                <button className="icon-btn small" title="Delete" onClick={async () => {
                  if (await confirmDialog('Delete session', s.saved ? 'Delete this saved queue?' : 'Delete the latest session?', 'Delete', true)) {
                    await call('queue.deleteSession', { id: s.id });
                    call('queue.sessions').then(setSessions);
                  }
                }}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          ))}
          <p className="muted small sessions-help">{HELP}</p>
        </aside>
      </div>
    </div>
  );
}

export { fetchTracks };
