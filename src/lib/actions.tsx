// Track, folder and playlist actions shared by every view (context menus,
// keyboard, drag & drop).
import { useEffect, useState } from 'react';
import { bridge, call, on } from './api';
import { lookupSection, useStore, View } from './store';
import { fetchTracks, getTrack } from './tracks';
import { confirmDialog, MenuItem, Modal, openMenu, prompt, showErrors, showModal, Stars } from '../components/ui';
import { basename, monthLabel, plural } from './format';
import { fieldLabel } from './meta';
import { editSmartPlaylist } from '../views/SmartEditor';

const S = () => useStore.getState();

// ---------------------------------------------------------------- playing
//
// Two kinds of actions:
// * PLAY actions (double-click, Play, Shuffle play) throw the current queue
//   away and build a new one.
// * Play next / Add to queue keep the queue and insert into it.

/** How a fresh queue is ordered.
 *  auto     = follow the current shuffle setting (double-click)
 *  ordered  = original order, turns shuffle off (Play)
 *  shuffled = shuffled order, turns shuffle on (Shuffle play) */
export type PlayMode = 'auto' | 'ordered' | 'shuffled';

/** Replaces the whole queue with `ids` and starts playing. `start` is the
 *  index of the track that must play first (a clicked track). */
export async function playQueue(ids: number[], label: string, mode: PlayMode = 'auto', start?: number) {
  if (!ids.length) {
    S().toast('Nothing to play here', 'info');
    return;
  }
  try {
    const st = await call('queue.replace', {
      file_ids: ids,
      label,
      index: start,
      shuffle: mode === 'auto' ? undefined : mode === 'shuffled',
    });
    if (st) useStore.setState({ player: { ...st, ts: Date.now() } });
  } catch (e) {
    S().toast(errText(e), 'error');
  }
}

/** A single track: a fresh queue of the whole list it is in (folder,
 *  playlist, search …), the clicked track first, the rest following the
 *  shuffle setting. Used by double-click, Enter and "Play" on one track. */
export async function playFrom(listIds: number[], index: number, label: string) {
  await playQueue(listIds, label, 'auto', index);
}

/** A collection (folder, playlist, several selected tracks). */
export async function playAll(ids: number[], label: string, mode: PlayMode = 'auto') {
  await playQueue(ids, label, mode);
}

export async function queueAdd(ids: number[], next = false) {
  if (!ids.length) return;
  await call('queue.add', { file_ids: ids, next });
  S().toast(next ? `${plural(ids.length, 'track')} will play next` : `${plural(ids.length, 'track')} added to the end of the queue`, 'ok');
}

/** Fresh queue in the given order (with the current shuffle setting). */
export async function playNow(ids: number[], label = '') {
  await playQueue(ids, label, 'auto');
}

export async function rate(ids: number[], rating: number) {
  await call('tracks.setRating', { ids, rating });
}

export async function addToPlaylist(pid: number, ids: number[]) {
  await call('playlists.add', { id: pid, file_ids: ids });
  const p = S().playlists.find((x) => x.id === pid);
  S().toast(`Added ${plural(ids.length, 'track')} to ${p?.name ?? 'playlist'}`, 'ok');
}

export async function newPlaylistWith(ids: number[], suggested = '') {
  const name = await prompt('New playlist', 'Name', suggested, 'Create');
  if (!name) return;
  const id = await call('playlists.create', { name, kind: 'static', file_ids: ids });
  S().toast(`Created ${name}`, 'ok');
  return id;
}

export function openEditor(ids: number[], tab?: string) {
  bridge.openEditor(ids, tab);
}

const errText = (e: any) => String(e?.message || e);

function playlistSubmenu(ids: () => Promise<number[]> | number[], suggested = ''): MenuItem[] {
  const pls = S().playlists.filter((p) => p.kind === 'static');
  return [
    { label: 'New playlist…', icon: 'plus', run: async () => newPlaylistWith(await ids(), suggested) },
    ...(pls.length ? [{ separator: true } as MenuItem] : []),
    ...pls.map((p) => ({ label: p.name, run: async () => addToPlaylist(p.id, await ids()) })),
  ];
}

// ------------------------------------------------------------ global / queue menus

function setQueueMode(patch: any) {
  return call('queue.setMode', patch).then((st) => {
    if (st) useStore.setState({ player: { ...st, ts: Date.now() } });
  });
}

/** Queue actions shared by the queue page, the panel and empty areas. */
export function queueMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }) {
  const st = S();
  const p = st.player;
  const repeat = p?.repeat ?? 'off';
  openMenu(e, [
    { label: p?.playing ? 'Pause' : 'Play', icon: p?.playing ? 'pause' : 'play', run: () => call('player.toggle') },
    { label: 'Next track', icon: 'next', run: () => call('player.next') },
    { label: 'Previous track', icon: 'prev', run: () => call('player.prev') },
    { separator: true },
    { label: 'Shuffle', checked: !!p?.shuffle, run: () => setQueueMode({ shuffle: !p?.shuffle }) },
    {
      label: 'Repeat',
      icon: 'repeat',
      submenu: [
        { label: 'Play queue once', checked: repeat === 'off', run: () => setQueueMode({ repeat: 'off' }) },
        { label: 'Repeat queue', checked: repeat === 'queue', run: () => setQueueMode({ repeat: 'queue' }) },
        { label: 'Repeat track', checked: repeat === 'track', run: () => setQueueMode({ repeat: 'track' }) },
      ],
    },
    { separator: true },
    { label: 'Clear played', icon: 'check', run: () => call('queue.clearPlayed') },
    { label: 'Clear queue', icon: 'trash', danger: true, run: () => call('queue.clear') },
    { label: 'Open full queue', icon: 'sidebar', run: () => st.navigate({ kind: 'queue' }) },
    {
      label: 'Save queue as session…',
      icon: 'save',
      run: async () => {
        const name = await prompt('Save queue', 'Session name', new Date().toLocaleString(), 'Save');
        if (!name) return;
        await call('queue.saveSession', { name });
        st.toast('Queue saved as a session', 'ok');
      },
    },
  ]);
}

function editMenuItems(): MenuItem[] {
  const run = (a: string) => () => {
    bridge.win('edit', a);
  };
  return [
    { label: 'Undo', icon: 'undo', run: run('undo') },
    { label: 'Redo', icon: 'redo', run: run('redo') },
    { separator: true },
    { label: 'Cut', icon: 'cut', run: run('cut') },
    { label: 'Copy', icon: 'copy', run: run('copy') },
    { label: 'Paste', icon: 'paste', run: run('paste') },
    { separator: true },
    { label: 'Select all', run: run('selectAll') },
  ];
}

/**
 * Fallback right-click menu for the whole window. Used as the top-level
 * onContextMenu handler: any area with a more specific menu calls
 * preventDefault() first, so this one only fills the gaps.
 */
export function appContextMenu(e: React.MouseEvent) {
  if (e.defaultPrevented) return;
  const el = e.target as HTMLElement | null;
  const isTextField =
    !!el &&
    (el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'file', 'color', 'button', 'submit', 'reset'].includes((el as HTMLInputElement).type)));
  if (isTextField) {
    openMenu(e, editMenuItems());
    return;
  }
  const st = S();
  const p = st.player;
  const hasTrack = !!p?.file_id;
  const extras: MenuItem[] = [];
  if (p) {
    extras.push(
      { label: p.playing ? 'Pause' : 'Play', icon: p.playing ? 'pause' : 'play', run: () => call('player.toggle') },
      { label: 'Next track', icon: 'next', run: () => call('player.next') },
      { label: 'Previous track', icon: 'prev', run: () => call('player.prev') },
      { separator: true },
      { label: 'Queue', icon: 'queue', checked: st.queueOpen, run: () => useStore.setState({ queueOpen: !st.queueOpen }) },
      { label: 'Right sidebar', icon: 'sidebar', checked: st.rightOpen, run: () => useStore.setState({ rightOpen: !st.rightOpen }) },
      {
        label: st.rightMode === 'lyrics' ? 'Show track information' : 'Show lyrics',
        icon: st.rightMode === 'lyrics' ? 'info' : 'lyrics',
        run: () => useStore.setState({ rightOpen: true, rightMode: st.rightMode === 'lyrics' ? 'info' : 'lyrics' }),
      },
      { separator: true },
    );
  }
  extras.push(
    { label: 'Back', icon: 'back', disabled: !st.back.length, run: () => st.goBack() },
    { label: 'Forward', icon: 'forward', disabled: !st.forward.length, run: () => st.goForward() },
    { separator: true },
    { label: 'Settings', icon: 'gear', run: () => st.navigate({ kind: 'settings' }) },
  );
  if (hasTrack) {
    const hit = el?.closest?.('[data-field]') as HTMLElement | null;
    const tag = hit?.dataset.field && hit.dataset.value ? { field: hit.dataset.field, text: hit.dataset.value } : undefined;
    trackMenu(e, [p!.file_id!], { extra: extras, tag });
  } else {
    openMenu(e, extras);
  }
}

// ------------------------------------------------------------ tag search

/** Display fields that can be searched by value, mapped to engine fields. */
const SEARCHABLE: Record<string, string> = {
  artist: 'artist',
  albumartist: 'albumartist',
  album: 'album',
  genre: 'genre',
  composer: 'composer',
  label: 'label',
  year: 'year',
  date: 'date',
  format: 'format',
  codec: 'codec',
};
const MULTI = new Set(['artist', 'albumartist', 'album', 'genre', 'composer', 'label']);

/** Values of a displayed field, split on ';' where the field holds several. */
export function tagValues(field: string, text: string): string[] {
  const multi = MULTI.has(field) || field.startsWith('tag:');
  const vals = multi ? text.split(';') : [text];
  return [...new Set(vals.map((v) => v.trim()).filter(Boolean))];
}

export function showTracksWith(field: string, value: string) {
  const f = SEARCHABLE[field] ?? (field.startsWith('tag:') ? field : null);
  if (!f) return;
  const v = f === 'year' ? Number(value) : f === 'format' ? value.toLowerCase() : value;
  S().navigate({ kind: 'search', label: `${fieldLabel(field)}: ${value}`, filter: { op: 'and', items: [{ field: f, cmp: 'is', value: v }] } });
}

/** Menu entries for a right-clicked tag value ("Show all tracks by …"). */
export function tagMenuItems(field: string, text: string, fileFolder?: string): MenuItem[] {
  if (field === 'foldername' && fileFolder) return [{ label: `Open folder “${basename(fileFolder)}”`, icon: 'folder', run: () => S().navigate({ kind: 'folder', path: fileFolder }) }];
  if (!SEARCHABLE[field] && !field.startsWith('tag:')) return [];
  const name = fieldLabel(field);
  return tagValues(field, text).map((v) => ({
    label: field === 'artist' || field === 'albumartist' ? `All tracks by “${v}”` : `All tracks with ${name.toLowerCase()} “${v}”`,
    icon: 'search',
    run: () => showTracksWith(field, v),
  }));
}

// ------------------------------------------------------------ metadata jobs

/** Runs a metadata write and reports the result in a toast. */
export async function writeMeta(ids: number[], set: Record<string, string[] | null>, pictures: any[], what: string): Promise<boolean> {
  const done = new Map<number, any>();
  const off = on('meta.done', (d) => done.set(d.job, d));
  try {
    const { job } = await call('meta.write', { file_ids: ids, set, pictures });
    if (ids.length > 3) S().toast(`${what}: writing ${plural(ids.length, 'file')}…`);
    const d: any = done.get(job) ?? (await new Promise((resolve) => {
      const off2 = on('meta.done', (x) => {
        if (x.job === job) {
          off2();
          resolve(x);
        }
      });
    }));
    const failed = d.results.filter((r: any) => !r.ok);
    const warned = d.results.filter((r: any) => r.ok && r.warnings?.length);
    const lines = [...failed, ...warned].map((r: any) => `${getTrack(r.id)?.filename ?? '#' + r.id}: ${r.error || r.warnings.join('; ')}`);
    if (!failed.length) S().toast(`${what}: ${plural(ids.length - failed.length, 'file')} updated${warned.length ? ` (${warned.length} with warnings)` : ''}`, 'ok', lines.length ? { label: 'Details', run: () => showErrors(what, lines) } : undefined);
    else S().toast(`${what}: ${failed.length} of ${ids.length} files could not be changed (originals untouched)`, 'error', { label: 'Details', run: () => showErrors(what, lines) });
    return !failed.length;
  } catch (e) {
    S().toast(errText(e), 'error');
    return false;
  } finally {
    off();
  }
}

/** Embeds the image on the clipboard as front cover of every given track. */
export async function applyClipboardCover(ids: number[]) {
  if (!ids.length) return;
  let img;
  try {
    img = await bridge.clipboardImage();
  } catch (e) {
    S().toast('Could not read the clipboard: ' + errText(e), 'error');
    return;
  }
  if (!img) {
    S().toast('The clipboard has no image. Copy a picture (or an image file) first.', 'error');
    return;
  }
  const cfg = S().ui.clipboardCover;
  if (ids.length > 1 && S().ui.confirmDestructive) {
    const ok = await confirmDialog(
      'Use copied image as cover',
      `Replace the front cover of ${plural(ids.length, 'file')} with the copied image${img.width ? ` (${img.width}×${img.height})` : ''}?\n\nOther pictures in the files are kept.`,
      'Replace covers',
    );
    if (!ok) return;
  }
  await writeMeta(ids, {}, [{ op: 'add', data_b64: img.data_b64, kind: 'Front Cover', description: '', replace: true, max_size: cfg.maxSize || undefined, format: img.source === 'image' && cfg.format === 'keep' ? 'png' : cfg.format }], 'Cover art');
}

/** Opens the "Find lyrics online" window: every track is searched, and you
 *  review (and can edit) the lyrics before anything is written. */
export function findLyrics(ids: number[]) {
  if (!ids.length) {
    S().toast('No tracks to search lyrics for', 'info');
    return;
  }
  bridge.openLyrics(ids);
}

export async function resetPlayCounts(ids: number[] | null) {
  const what = ids ? (ids.length === 1 ? 'this track' : plural(ids.length, 'track')) : 'every track';
  const ok = await confirmDialog(
    'Reset play counts',
    `Set the play count of ${what} back to zero?\n\nAll counted plays, manual edits and imported plays of ${ids ? 'these tracks' : 'your library'} are removed${ids ? '' : ' (statistics start from scratch)'}. "Recently played" is kept.\n\nA copy of the database is saved in the snapshots folder first, so this can be undone by restoring it.`,
    'Reset',
    true,
  );
  if (!ok) return;
  try {
    const r = await call('stats.reset', ids ? { file_ids: ids } : {});
    S().toast(`Play counts reset (${plural(r.removed, 'play')} removed)`, 'ok', { label: 'Show backup', run: () => bridge.reveal(r.snapshot) });
  } catch (e) {
    S().toast(errText(e), 'error');
  }
}

// ------------------------------------------------------------ track menu

/** `list`: the list the clicked track belongs to (folder, playlist …), so
 *  "Play" on one track plays that whole list starting with it. */
export function trackMenu(
  e: React.MouseEvent,
  ids: number[],
  ctx: {
    view?: View;
    positions?: number[];
    extra?: MenuItem[];
    tag?: { field: string; text: string };
    list?: { ids: number[]; index: number; label: string };
    /** Replaces "Play" for one track (e.g. a queue entry jumps to itself). */
    play?: () => void;
  } = {},
) {
  const st = S();
  const one = ids.length === 1 ? getTrack(ids[0]) : undefined;
  const tagItems = ctx.tag ? tagMenuItems(ctx.tag.field, ctx.tag.text, one?.folder) : [];
  const list = ctx.list;
  const play: MenuItem[] =
    ids.length > 1
      ? [
          { label: `Play ${ids.length} tracks`, icon: 'play', run: () => playAll(ids, `${ids.length} selected tracks`, 'ordered') },
          { label: 'Shuffle play', icon: 'shuffle', run: () => playAll(ids, `${ids.length} selected tracks`, 'shuffled') },
        ]
      : [{ label: 'Play', icon: 'play', run: () => (ctx.play ? ctx.play() : list ? playFrom(list.ids, list.index, list.label) : playNow(ids, one?.title || '')) }];
  const items: MenuItem[] = [
    ...(tagItems.length ? [...tagItems, { separator: true } as MenuItem] : []),
    ...play,
    { label: 'Play next', icon: 'playnext', run: () => queueAdd(ids, true) },
    { label: 'Add to queue', icon: 'queue', run: () => queueAdd(ids) },
    { label: 'Add to playlist', icon: 'playlist', submenu: playlistSubmenu(() => ids) },
    { separator: true },
  ];
  if (st.ui.ratingsEnabled) {
    items.push({
      label: 'Rating',
      icon: 'star',
      submenu: [0, 1, 2, 3, 4, 5].map((r) => ({
        label: r === 0 ? 'No rating' : '★'.repeat(r),
        checked: one ? one.rating === r : false,
        run: () => rate(ids, r),
      })),
    });
  }
  items.push(
    { label: ids.length > 1 ? `Edit metadata (${ids.length})…` : 'Edit metadata…', icon: 'edit', hint: 'Ctrl+E', run: () => openEditor(ids) },
    { label: ids.length > 1 ? `Use copied image as cover (${ids.length})` : 'Use copied image as cover', icon: 'image', run: () => applyClipboardCover(ids) },
    { label: ids.length > 1 ? `Find lyrics online (${ids.length})…` : 'Find lyrics online…', icon: 'lyrics', run: () => findLyrics(ids) },
    {
      label: 'Play count',
      icon: 'chart',
      submenu: [
        { label: 'Edit play count…', icon: 'edit', run: () => editPlayCounts(ids) },
        { label: ids.length > 1 ? `Reset play counts (${ids.length})…` : 'Reset play count…', icon: 'refresh', danger: true, run: () => resetPlayCounts(ids) },
      ],
    },
    { separator: true },
  );
  if (one) {
    items.push(
      { label: 'Go to folder', icon: 'folder', run: () => st.navigate({ kind: 'folder', path: one.folder }) },
      { label: 'Show in file manager', icon: 'link', run: () => bridge.reveal(one.path) },
    );
  }
  if (ctx.extra?.length) items.push({ separator: true }, ...ctx.extra);
  openMenu(e, items);
}

// ------------------------------------------------------------ folders

export async function folderIds(path: string | null): Promise<number[]> {
  const view: View = { kind: 'folder', path };
  const sort = lookupSection(S().ui.sorts, view, []);
  return call('library.query', { scope: path ? { kind: 'folder', path } : { kind: 'all' }, sort });
}

export async function playFolder(path: string | null, mode: PlayMode = 'auto') {
  const ids = await folderIds(path);
  await playAll(ids, path ? basename(path) : 'All music', mode);
}

export function folderMenu(
  e: React.MouseEvent,
  path: string | null,
  opts: { count?: number; root?: { id: number; path: string }; expandAll?: () => void; collapseAll?: () => void } = {},
) {
  const ids = () => folderIds(path);
  const name = path ? basename(path) : 'All music';
  const many = (opts.count ?? 2) > 1;
  const items: MenuItem[] = [
    { label: 'Play', icon: 'play', run: () => playFolder(path, 'ordered') },
    { label: 'Shuffle play', icon: 'shuffle', run: () => playFolder(path, 'shuffled') },
    { label: 'Play next', icon: 'playnext', run: async () => queueAdd(await ids(), true) },
    { label: 'Add to queue', icon: 'queue', run: async () => queueAdd(await ids()) },
    { label: 'Add to playlist', icon: 'playlist', submenu: playlistSubmenu(ids, name) },
    { separator: true },
    { label: many ? `Edit metadata of ${opts.count ? plural(opts.count, 'track') : 'all tracks'}…` : 'Edit metadata…', icon: 'edit', run: async () => openEditor(await ids()) },
    { label: 'Use copied image as cover', icon: 'image', run: async () => applyClipboardCover(await ids()) },
    { label: 'Find lyrics online…', icon: 'lyrics', run: async () => findLyrics(await ids()) },
    { label: 'Reset play counts…', icon: 'chart', run: async () => resetPlayCounts(await ids()) },
    { separator: true },
  ];
  if (opts.expandAll) items.push({ label: 'Expand all subfolders', icon: 'chevDown', run: opts.expandAll });
  if (opts.collapseAll) items.push({ label: 'Collapse all subfolders', icon: 'chev', run: opts.collapseAll });
  if (path) {
    items.push(
      { label: 'Rescan this folder', icon: 'refresh', run: () => call('library.rescanFolder', { path }).catch((x) => S().toast(errText(x), 'error')) },
      { label: 'Copy folder path', icon: 'link', run: () => navigator.clipboard.writeText(path).then(() => S().toast('Path copied', 'ok')) },
      { label: 'Show in file manager', icon: 'folder', run: () => bridge.reveal(path) },
    );
  }
  if (opts.root) {
    const r = opts.root;
    items.push({ separator: true }, {
      label: 'Stop monitoring this folder…',
      icon: 'x',
      danger: true,
      run: async () => {
        if (await confirmDialog('Stop monitoring', `Stop monitoring ${r.path}?\n\nIts tracks will be marked offline (ratings, plays and playlists are kept). Add the folder again later to bring them back.`, 'Stop monitoring', true)) {
          await call('library.removeRoot', { id: r.id });
          S().refreshInfo();
        }
      },
    });
  }
  openMenu(e, items);
}

// ------------------------------------------------------------ playlists

export async function playlistIds(id: number): Promise<number[]> {
  return call('library.query', { scope: { kind: 'playlist', id }, sort: lookupSection(S().ui.sorts, { kind: 'playlist', id }, []) });
}

export async function playPlaylist(p: any, mode: PlayMode = 'auto') {
  await playAll(await playlistIds(p.id), p.name, mode);
}

export async function setPlaylistCover(p: any, from: 'file' | 'clipboard' | 'clear') {
  try {
    if (from === 'clear') await call('playlists.setCover', { id: p.id, clear: true });
    else if (from === 'file') {
      const f: string[] = await bridge.dialog('open', { title: `Cover for ${p.name}`, filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }] });
      if (!f[0]) return;
      await call('playlists.setCover', { id: p.id, path: f[0] });
    } else {
      const img = await bridge.clipboardImage();
      if (!img) {
        S().toast('The clipboard has no image. Copy a picture (or an image file) first.', 'error');
        return;
      }
      await call('playlists.setCover', { id: p.id, data_b64: img.data_b64 });
    }
    S().toast(from === 'clear' ? 'Cover removed' : 'Cover updated', 'ok');
  } catch (e) {
    S().toast(errText(e), 'error');
  }
}

export async function deletePlaylist(p: any) {
  if (!(await confirmDialog('Delete playlist', `Delete “${p.name}”? The tracks themselves are not affected.`, 'Delete', true))) return;
  await call('playlists.delete', { id: p.id });
  const v = S().view;
  if (v.kind === 'playlist' && v.id === p.id) S().navigate({ kind: 'playlists' });
}

/** One line describing a playlist entry whose track is not in this library. */
export const trackHint = (m: any): string => [m.artist, m.title].filter(Boolean).join(' – ') || m.path || m.uuid || 'Unknown track';

/** Shows a playlist's entries without a file here and offers to drop them. */
export async function reviewUnresolved(p: any) {
  const l: any[] = await call('playlists.unresolved', { id: p.id });
  if (!l.length) return;
  const names = l.slice(0, 12).map(trackHint).join('\n') + (l.length > 12 ? `\n… and ${l.length - 12} more` : '');
  const text = `${names}\n\nThey stay in “${p.name}” and appear at their place once the track is in one of your music folders. Remove them from the playlist instead?`;
  if (await confirmDialog('Tracks not in this library', text, 'Remove from playlist', true)) await call('playlists.removeUnresolved', { id: p.id });
}

export function playlistMenu(e: React.MouseEvent, p: any) {
  const ids = () => playlistIds(p.id);
  openMenu(e, [
    { label: 'Play', icon: 'play', run: () => playPlaylist(p, 'ordered') },
    { label: 'Shuffle play', icon: 'shuffle', run: () => playPlaylist(p, 'shuffled') },
    { label: 'Play next', icon: 'playnext', run: async () => queueAdd(await ids(), true) },
    { label: 'Add to queue', icon: 'queue', run: async () => queueAdd(await ids()) },
    { separator: true },
    { label: 'Rename…', icon: 'edit', run: async () => {
      const n = await prompt('Rename playlist', 'Name', p.name, 'Rename');
      if (n) call('playlists.update', { id: p.id, name: n });
    } },
    { label: 'Edit description…', icon: 'lyrics', run: async () => {
      const d = await prompt('Playlist description', 'Description', p.description ?? '', 'Save', { allowEmpty: true, multiline: true });
      if (d != null) call('playlists.update', { id: p.id, description: d });
    } },
    ...(p.kind === 'smart' ? [{ label: 'Edit rules…', icon: 'smart', run: () => editSmartPlaylist(p) } as MenuItem] : []),
    {
      label: 'Cover image',
      icon: 'image',
      submenu: [
        { label: 'Choose image…', icon: 'image', run: () => setPlaylistCover(p, 'file') },
        { label: 'Use copied image', icon: 'download', run: () => setPlaylistCover(p, 'clipboard') },
        { separator: true },
        { label: 'Use track covers', icon: 'grid', disabled: !p.cover, run: () => setPlaylistCover(p, 'clear') },
      ],
    },
    { label: 'Duplicate', icon: 'plus', run: () => call('playlists.duplicate', { id: p.id }) },
    ...(p.unresolved ? [{ label: `Tracks not in this library (${p.unresolved})…`, icon: 'x', run: () => reviewUnresolved(p) } as MenuItem] : []),
    { label: 'Export as M3U8…', icon: 'upload', run: () => exportPlaylist(p) },
    { separator: true },
    { label: 'Delete…', icon: 'trash', danger: true, run: () => deletePlaylist(p) },
  ]);
}

export async function importPlaylists() {
  const files: string[] = await bridge.dialog('open', { title: 'Import playlist', filters: [{ name: 'Playlists', extensions: ['m3u', 'm3u8'] }], multi: true });
  for (const f of files) {
    try {
      const r = await call('playlists.importM3u', { path: f });
      S().toast(`Imported ${r.added} tracks${r.missing.length ? `, ${r.missing.length} not found in library` : ''}`, r.missing.length ? 'info' : 'ok');
    } catch (e) {
      S().toast(errText(e), 'error');
    }
  }
}

export async function exportPlaylist(p: any, ids?: number[]) {
  const path: string | null = await bridge.dialog('save', { title: 'Export playlist', defaultPath: `${p.name}.m3u8`, filters: [{ name: 'M3U8 playlist', extensions: ['m3u8', 'm3u'] }] });
  if (!path) return;
  const fileIds = ids ?? (await playlistIds(p.id));
  const n = await call('playlists.exportM3u', { file_ids: fileIds, path, relative: true });
  S().toast(`Exported ${n} tracks`, 'ok');
}

/** "+" menu: new / smart / import. */
export function newPlaylistMenu(e: React.MouseEvent) {
  openMenu(e, [
    { label: 'New playlist…', icon: 'playlist', run: () => newPlaylistWith([]) },
    { label: 'New smart playlist…', icon: 'smart', run: () => editSmartPlaylist(null) },
    { separator: true },
    { label: 'Import M3U / M3U8…', icon: 'download', run: () => importPlaylists() },
  ]);
}

// ------------------------------------------------------------ play counts

export function editPlayCounts(ids: number[]) {
  showModal((close) => <PlayCountDialog ids={ids} close={close} />);
}

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function PlayCountDialog({ ids, close }: { ids: number[]; close: () => void }) {
  const single = ids.length === 1;
  const [data, setData] = useState<any>(null);
  const [month, setMonth] = useState(thisMonth());
  const [amount, setAmount] = useState(1);
  const [mode, setMode] = useState<'add' | 'sub' | 'set' | 'lifetime'>('add');
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<string>('');

  const reload = () => single && call('stats.months', { file_id: ids[0] }).then(setData);
  useEffect(() => {
    reload();
    fetchTracks(ids.slice(0, 3)).then((ts) => setNames(ts.map((t) => t.title || t.filename).join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '')));
  }, []);

  async function apply() {
    setBusy(true);
    try {
      if (mode === 'lifetime') await call('stats.edit', { file_ids: ids, lifetime: true, value: amount });
      else await call('stats.edit', { file_ids: ids, month, mode: mode === 'set' ? 'set' : 'add', value: mode === 'sub' ? -amount : amount });
      S().toast('Play counts updated', 'ok');
      if (single) reload();
      else close();
    } catch (e: any) {
      S().toast(String(e.message || e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function setMonthValue(m: string, v: number) {
    await call('stats.edit', { file_ids: ids, month: m, mode: 'set', value: v });
    reload();
  }

  return (
    <Modal title={single ? 'Play count' : `Play counts — ${ids.length} tracks`} onClose={close} wide={560}>
      <p className="muted small">{names}</p>
      {single && data && (
        <div className="pc-summary">
          <div className="kpi">
            <b>{data.total}</b>
            <span>lifetime plays</span>
          </div>
          <div className="pc-months">
            {data.months.length === 0 && <p className="muted">No plays recorded yet.</p>}
            {data.months
              .slice()
              .reverse()
              .map((m: any) => (
                <div key={m.month} className="pc-row">
                  <span>{monthLabel(m.month)}</span>
                  <span className="muted small">{data.automatic[m.month] ? `${data.automatic[m.month]} counted here` : ''}</span>
                  <input
                    type="number"
                    min={0}
                    defaultValue={m.plays}
                    onBlur={(e) => {
                      const v = Math.max(0, Number(e.target.value) || 0);
                      if (v !== m.plays) setMonthValue(m.month, v);
                    }}
                  />
                </div>
              ))}
          </div>
        </div>
      )}
      <div className="pc-editor">
        <select value={mode} onChange={(e) => setMode(e.target.value as any)}>
          <option value="add">Add plays to</option>
          <option value="sub">Subtract plays from</option>
          <option value="set">Set plays for</option>
          <option value="lifetime">Set lifetime total to</option>
        </select>
        {mode !== 'lifetime' && (
          <>
            <input type="month" value={month === 'undated' ? '' : month} onChange={(e) => setMonth(e.target.value || thisMonth())} />
            <label className="inline-check">
              <input type="checkbox" checked={month === 'undated'} onChange={(e) => setMonth(e.target.checked ? 'undated' : thisMonth())} /> undated
            </label>
          </>
        )}
        <input type="number" min={0} value={amount} onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))} style={{ width: 80 }} />
        <button className="btn primary" disabled={busy} onClick={apply}>
          Apply
        </button>
      </div>
      <p className="muted small">
        Monthly and lifetime totals always stay in sync. "Set lifetime total" adjusts an undated bucket, so your monthly history is never rewritten. Months
        never go below zero.
      </p>
    </Modal>
  );
}

export function RatingInline({ id }: { id: number }) {
  const t = getTrack(id);
  if (!t) return null;
  return <Stars value={t.rating} onChange={(v) => rate([id], v)} />;
}
