import { useEffect, useState } from 'react';
import { bridge, call } from '../lib/api';
import { useStore, View } from '../lib/store';
import { addToPlaylist, folderMenu, newPlaylistWith, playFolder } from '../lib/actions';
import { naturalCompare } from '../lib/sortkey';
import { plural } from '../lib/format';
import { Icon } from './Icon';
import { openMenu, pressable } from './ui';
import { DRAG_MIME } from './TrackView';
import { Spectrum } from './Spectrum';

interface Node {
  name: string;
  path: string;
  count: number;
  unavailable: number;
  children: Node[];
  rootId?: number;
}

function buildTree(roots: any[], folders: [string, number, number][], sep: string): Node[] {
  const byPath = new Map<string, Node>();
  const out: Node[] = [];
  for (const r of roots) {
    const n: Node = { name: r.path.split(sep).filter(Boolean).pop() || r.path, path: r.path, count: 0, unavailable: 0, children: [], rootId: r.id };
    byPath.set(r.path, n);
    out.push(n);
  }
  for (const [f, cnt, unav] of folders) {
    const root = roots.find((r) => f === r.path || f.startsWith(r.path.endsWith(sep) ? r.path : r.path + sep));
    if (!root) continue;
    const rel = f.slice(root.path.length).split(sep).filter(Boolean);
    let cur = byPath.get(root.path)!;
    let p = root.path;
    cur.count += cnt;
    cur.unavailable += unav;
    for (const part of rel) {
      p = p.endsWith(sep) ? p + part : p + sep + part;
      let n = byPath.get(p);
      if (!n) {
        n = { name: part, path: p, count: 0, unavailable: 0, children: [] };
        byPath.set(p, n);
        cur.children.push(n);
      }
      n.count += cnt;
      n.unavailable += unav;
      cur = n;
    }
  }
  // same order as the engine's "folder order" for tracks (lib/sortkey.ts), so
  // a folder's subfolders and its tracks are always listed alike
  const sortRec = (ns: Node[]) => {
    ns.sort((a, b) => naturalCompare(a.name, b.name));
    ns.forEach((n) => sortRec(n.children));
  };
  out.forEach((n) => sortRec(n.children));
  return out;
}

function allPaths(n: Node, out: string[] = []): string[] {
  if (n.children.length) out.push(n.path);
  n.children.forEach((c) => allPaths(c, out));
  return out;
}

interface TreeCtx {
  open: Set<string>;
  toggle: (p: string) => void;
  setMany: (paths: string[], on: boolean) => void;
  active: string | null;
  showCounts: boolean;
}

function FolderNode({ node, depth, ctx }: { node: Node; depth: number; ctx: TreeCtx }) {
  const navigate = useStore((s) => s.navigate);
  const dbl = useStore((s) => s.ui.folderDoubleClick);
  const isOpen = ctx.open.has(node.path);
  const sub = node.children.length > 0;
  return (
    <>
      <div
        className={'tree-item' + (ctx.active === node.path ? ' active' : '')}
        style={{ paddingLeft: 10 + depth * 14 }}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={ctx.active === node.path}
        aria-expanded={sub ? isOpen : undefined}
        tabIndex={0}
        onKeyDown={(e) => {
          const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
          if (e.key === 'Enter') navigate({ kind: 'folder', path: node.path });
          else if (plain && sub && ((e.key === 'ArrowRight' && !isOpen) || (e.key === 'ArrowLeft' && isOpen))) ctx.toggle(node.path);
        }}
        onClick={() => navigate({ kind: 'folder', path: node.path })}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('.twisty')) return;
          if (dbl === 'play') playFolder(node.path);
          else if (sub) ctx.toggle(node.path);
        }}
        onContextMenu={(e) =>
          folderMenu(e, node.path, {
            count: node.count,
            root: node.rootId != null ? { id: node.rootId, path: node.path } : undefined,
            expandAll: sub ? () => ctx.setMany(allPaths(node), true) : undefined,
            collapseAll: sub ? () => ctx.setMany(allPaths(node), false) : undefined,
          })
        }
        title={`${node.path}\n${plural(node.count, 'track')}${node.unavailable ? ` (${node.unavailable} unavailable)` : ''}\nDouble-click to ${dbl === 'play' ? 'play' : 'expand'}`}
      >
        <span
          className={'twisty' + (sub ? '' : ' hidden') + (isOpen ? ' open' : '')}
          onClick={(e) => {
            e.stopPropagation();
            ctx.toggle(node.path);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Icon name="chev" size={12} />
        </span>
        <Icon name="folder" size={14} className="tree-icon" />
        <span className="tree-name">{node.name}</span>
        {node.unavailable > 0 && <span className="dot-warn" title={`${node.unavailable} unavailable`} />}
        {ctx.showCounts && <span className="tree-count">{node.count}</span>}
      </div>
      {isOpen && node.children.map((c) => <FolderNode key={c.path} node={c} depth={depth + 1} ctx={ctx} />)}
    </>
  );
}

function NavItem({ icon, label, view, badge, match, className, ...rest }: { icon: string; label: string; view: View; badge?: number | string; match?: (v: View) => boolean } & React.HTMLAttributes<HTMLDivElement>) {
  const cur = useStore((s) => s.view);
  const navigate = useStore((s) => s.navigate);
  const active = match ? match(cur) : cur.kind === view.kind;
  // className is taken out of `rest`: spread after ours it would replace it
  return (
    <div
      {...rest}
      className={'nav-item' + (active ? ' active' : '') + (className ? ' ' + className : '')}
      role="link"
      aria-current={active ? 'page' : undefined}
      onClick={() => navigate(view)}
      {...pressable(() => navigate(view))}
    >
      <Icon name={icon} size={17} />
      <span>{label}</span>
      {badge ? <span className="badge">{badge}</span> : null}
    </div>
  );
}

export function Sidebar() {
  const info = useStore((s) => s.info);
  const libVersion = useStore((s) => s.libVersion);
  const playlists = useStore((s) => s.playlists);
  const view = useStore((s) => s.view);
  const navigate = useStore((s) => s.navigate);
  const ui = useStore((s) => s.ui);
  const [tree, setTree] = useState<Node[]>([]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('openFolders') || '[]')));
  const [dropPl, setDropPl] = useState(false);

  useEffect(() => {
    call('library.folders').then((r) => setTree(buildTree(r.roots, r.folders, r.sep)));
  }, [libVersion, info?.roots?.length]);

  const save = (n: Set<string>) => {
    setOpen(n);
    localStorage.setItem('openFolders', JSON.stringify([...n]));
  };
  const ctx: TreeCtx = {
    open,
    active: view.kind === 'folder' ? view.path : null,
    showCounts: ui.showFolderCounts,
    toggle: (p) => {
      const n = new Set(open);
      n.has(p) ? n.delete(p) : n.add(p);
      save(n);
    },
    setMany: (paths, on) => {
      const n = new Set(open);
      paths.forEach((p) => (on ? n.add(p) : n.delete(p)));
      save(n);
    },
  };

  const health = info?.counts ? info.counts.missing + info.counts.offline + info.counts.unreadable + info.counts.conflicts : 0;
  const statics = playlists.filter((p) => p.kind === 'static');

  return (
    <aside className="sidebar">
      <nav className="nav-group">
        <NavItem icon="search" label="Search" view={{ kind: 'search' }} />
        <NavItem
          icon="playlist"
          label="Playlists"
          view={{ kind: 'playlists' }}
          match={(v) => v.kind === 'playlists' || v.kind === 'playlist'}
          badge={playlists.length || undefined}
          className={dropPl ? 'drop' : ''}
          title="Playlists — drop tracks here to add them to one"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(DRAG_MIME)) {
              e.preventDefault();
              setDropPl(true);
            }
          }}
          onDragLeave={() => setDropPl(false)}
          onDrop={(e) => {
            setDropPl(false);
            const d = JSON.parse(e.dataTransfer.getData(DRAG_MIME) || '{}');
            if (!d.ids?.length) return;
            openMenu({ clientX: e.clientX, clientY: e.clientY }, [
              { label: `New playlist with ${plural(d.ids.length, 'track')}…`, icon: 'plus', run: () => newPlaylistWith(d.ids) },
              ...(statics.length ? [{ separator: true }] : []),
              ...statics.map((p) => ({ label: p.name, icon: 'playlist', run: () => addToPlaylist(p.id, d.ids) })),
            ]);
          }}
        />
        <NavItem icon="queue" label="Queue" view={{ kind: 'queue' }} />
        <NavItem icon="history" label="Recently played" view={{ kind: 'history' }} />
        <NavItem icon="chart" label="Statistics" view={{ kind: 'stats' }} />
        <NavItem icon="sliders" label="Sound" view={{ kind: 'sound' }} />
      </nav>

      <div className="side-section">
        <div className="side-head">
          <span>Folders</span>
          <button className="icon-btn small" title="Add a music folder" onClick={() => addFolders()}>
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div role="tree" aria-label="Folders">
        <div
          className={'tree-item all' + (view.kind === 'folder' && view.path === null ? ' active' : '')}
          role="treeitem"
          aria-level={1}
          aria-selected={view.kind === 'folder' && view.path === null}
          onClick={() => navigate({ kind: 'folder', path: null })}
          {...pressable(() => navigate({ kind: 'folder', path: null }))}
          onDoubleClick={() => ui.folderDoubleClick === 'play' && playFolder(null)}
          onContextMenu={(e) =>
            folderMenu(e, null, {
              count: info?.counts?.total,
              expandAll: () => ctx.setMany(tree.flatMap((n) => [n.path, ...allPaths(n)]), true),
              collapseAll: () => ctx.setMany(tree.flatMap((n) => [n.path, ...allPaths(n)]), false),
            })
          }
        >
          <span className="twisty hidden" />
          <Icon name="disc" size={14} className="tree-icon" />
          <span className="tree-name">All music</span>
          {ui.showFolderCounts && <span className="tree-count">{info?.counts?.total ?? ''}</span>}
        </div>
        {tree.map((n) => (
          <FolderNode key={n.path} node={n} depth={0} ctx={ctx} />
        ))}
        </div>
        {tree.length === 0 && (
          <button className="btn wide subtle" onClick={() => addFolders()}>
            <Icon name="plus" size={15} /> Add music folder
          </button>
        )}
      </div>

      {ui.viz.enabled && ui.viz.inSidebar && <Spectrum className="side-spectrum" height={46} />}

      <div className="side-bottom">
        <NavItem
          icon="gear"
          label="Settings"
          view={{ kind: 'settings' }}
          badge={health ? <span title={`Library health: ${health} to check`}>{health}</span> as any : undefined}
        />
      </div>
    </aside>
  );
}

export async function addFolders() {
  const paths: string[] = await bridge.dialog('folder', { title: 'Add music folders' });
  for (const p of paths) {
    try {
      await call('library.addRoot', { path: p });
      useStore.getState().toast(`Monitoring ${p}`, 'ok');
    } catch (e: any) {
      useStore.getState().toast(String(e.message || e), 'error');
    }
  }
  useStore.getState().refreshInfo();
}
