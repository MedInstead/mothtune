// Library health: the numbers at the top (each one opens its list) and what
// can be done about the tracks in that list.
import { ReactNode } from 'react';
import { bridge, call } from '../lib/api';
import { plural } from '../lib/format';
import { useStore } from '../lib/store';
import { getTrack } from '../lib/tracks';
import { addUuids, renewUuids } from '../lib/uuids';
import { confirmDialog } from './ui';

export const HEALTH_TABS = [
  { value: 'missing', label: 'Missing' },
  { value: 'unreadable', label: 'Unreadable' },
  { value: 'conflicts', label: 'Shared UUIDs' },
  { value: 'offline', label: 'Offline' },
  { value: 'no_uuid', label: 'Without UUID' },
];

/** The list to start with: the first one that has something in it. */
export const firstHealthTab = (counts: any): string => HEALTH_TABS.find((t) => counts?.[t.value] > 0)?.value ?? 'missing';

export const healthEmpty: Record<string, string> = {
  missing: 'No files are missing.',
  unreadable: 'Every file can be read.',
  conflicts: 'No two tracks share a UUID.',
  offline: 'All your music folders are available.',
  no_uuid: 'Every track has a UUID.',
};

const HELP: Record<string, string> = {
  missing: 'These files disappeared from your music folders. Ratings and play counts are kept, and the tracks come back by themselves if the files reappear.',
  unreadable: 'These files could not be opened. They may be damaged or not fully copied. Every scan tries them again.',
  conflicts: 'These tracks have the same UUID as another file, so they share one rating and play count. That is fine for copies of the same song; different songs need their own.',
  offline: 'These files are in a folder or on a drive that is not connected. They come back by themselves.',
  no_uuid: 'These tracks play and count normally, but their ratings and play counts stay on this computer and are not synced. A UUID makes a track recognisable everywhere.',
};

export function HealthPanel({ tab, onTab, ids, filtered }: { tab: string; onTab: (t: string) => void; ids: number[]; filtered: boolean }) {
  const counts = useStore((s) => s.info?.counts);
  const roots = useStore((s) => s.info?.roots);
  const busy = useStore((s) => !!s.uuidJob);
  const selection = useStore((s) => s.selection);
  const navigate = useStore((s) => s.navigate);
  const listed = new Set(ids);
  const sel = selection.filter((id) => listed.has(id));
  const all = filtered ? `${ids.length.toLocaleString()} listed` : ids.length === 1 ? 'this track' : `all ${ids.length.toLocaleString()}`;

  /** One button for the selected tracks (if any) and one for the whole list. */
  const both = (verb: string, run: (ids: number[]) => void, cls = 'primary', whole = `${verb} ${all}…`): ReactNode => (
    <>
      {sel.length > 0 && sel.length < ids.length && (
        <button className={'btn ' + cls} disabled={busy} onClick={() => run(sel)}>
          {verb} {sel.length.toLocaleString()} selected…
        </button>
      )}
      <button className={'btn ' + (sel.length > 0 && sel.length < ids.length ? '' : cls)} disabled={busy} onClick={() => run(ids)}>
        {whole}
      </button>
    </>
  );

  const forget = async (which: number[]) => {
    const ok = await confirmDialog(
      'Forget missing files',
      `Remove ${plural(which.length, 'missing track')} from the library?\n\nPlay history and ratings stay in the statistics, and playlists remember the tracks: they come back if the files reappear in a music folder.`,
      'Forget',
      true,
    );
    if (ok) await call('library.purge', { ids: which });
  };

  const actions: Record<string, () => ReactNode> = {
    missing: () => both('Forget', forget, 'danger'),
    unreadable: () =>
      sel.length === 1 && getTrack(sel[0]) ? (
        <button className="btn" onClick={() => bridge.reveal(getTrack(sel[0])!.path)}>
          Show in folder
        </button>
      ) : null,
    conflicts: () => both('New UUIDs for', renewUuids, 'primary', 'Give duplicates their own UUID…'),
    offline: () => (
      <button className="btn" onClick={() => navigate({ kind: 'settings', section: 'library' })}>
        Music folders
      </button>
    ),
    no_uuid: () => (
      <>
        {both('Add UUIDs to', addUuids)}
        <button className="btn ghost" onClick={() => navigate({ kind: 'settings', section: 'identity' })}>
          UUID settings
        </button>
      </>
    ),
  };
  const offline: string[] = (roots ?? []).filter((r: any) => !r.online).map((r: any) => r.path);

  return (
    <div className="health-panel">
      <div className="kpis health-kpis" role="group" aria-label="Lists">
        {HEALTH_TABS.map((t) => {
          const n = counts?.[t.value] ?? 0;
          return (
            <button key={t.value} className={'kpi' + (t.value === tab ? ' on' : '') + (n ? '' : ' none')} aria-pressed={t.value === tab} onClick={() => onTab(t.value)}>
              <b>{n.toLocaleString()}</b>
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>
      {ids.length > 0 && (
        <>
          <p className="muted">
            {HELP[tab]}
            {tab === 'offline' && offline.length > 0 && ` Not connected: ${offline.join(', ')}.`}
          </p>
          <div className="health-actions">{actions[tab]?.()}</div>
        </>
      )}
    </div>
  );
}
