import { useEffect } from 'react';
import { call } from './lib/api';
import { useStore } from './lib/store';
import { Backdrop } from './components/Backdrop';
import { TitleBar } from './components/TitleBar';
import { Sidebar, addFolders } from './components/Sidebar';
import { PlayBar } from './components/PlayBar';
import { NowPlaying } from './components/NowPlaying';
import { MenuHost, ModalHost, Toasts } from './components/ui';
import { LibraryView } from './views/LibraryView';
import { QueueView } from './views/QueueView';
import { StatsView } from './views/StatsView';
import { SoundView } from './views/SoundView';
import { importBackup, SettingsView } from './views/SettingsView';
import { EditorWindow } from './views/EditorWindow';
import { LyricsWindow } from './views/LyricsWindow';
import { useMediaSession } from './lib/media';
import { PlaylistsView } from './views/PlaylistsView';
import { bridge } from './lib/api';
import { Icon } from './components/Icon';
import { appContextMenu } from './lib/actions';

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

function useShortcuts() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (e.key === ' ' && !isTyping(e)) {
        e.preventDefault();
        call('player.toggle');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        st.navigate({ kind: 'search' });
      } else if (e.altKey && e.key === 'ArrowLeft') st.goBack();
      else if (e.altKey && e.key === 'ArrowRight') st.goForward();
      else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowRight' && !isTyping(e)) call('player.next');
      else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowLeft' && !isTyping(e)) call('player.prev');
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        useStore.setState({ rightOpen: true, rightMode: st.rightMode === 'lyrics' ? 'info' : 'lyrics' });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'q' && !e.shiftKey) {
        e.preventDefault();
        useStore.setState({ queueOpen: !st.queueOpen });
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && ['1', '2', '3'].includes(e.key)) {
        e.preventDefault();
        st.setUi({ displayMode: (['grid', 'hybrid', 'list'] as const)[Number(e.key) - 1] });
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        e.preventDefault();
        const z = e.key === '0' ? 1 : Math.round((st.ui.zoom + (e.key === '-' ? -0.1 : 0.1)) * 10) / 10;
        st.setUi({ zoom: Math.max(0.7, Math.min(1.6, z)) });
      } else if (!isTyping(e) && e.key === 'ArrowRight' && e.shiftKey) {
        const p = st.player;
        if (p) call('player.seek', { position: p.position + 10 });
      } else if (!isTyping(e) && e.key === 'ArrowLeft' && e.shiftKey) {
        const p = st.player;
        if (p) call('player.seek', { position: Math.max(0, p.position - 10) });
      }
    };
    window.addEventListener('keydown', h);
    const mouse = (e: MouseEvent) => {
      if (e.button === 3) useStore.getState().goBack();
      if (e.button === 4) useStore.getState().goForward();
    };
    window.addEventListener('mouseup', mouse);
    return () => {
      window.removeEventListener('keydown', h);
      window.removeEventListener('mouseup', mouse);
    };
  }, []);
}

function Main() {
  const view = useStore((s) => s.view);
  switch (view.kind) {
    case 'queue':
      return <QueueView />;
    case 'stats':
      return <StatsView />;
    case 'sound':
      return <SoundView />;
    case 'settings':
      return <SettingsView section={view.section} sub={view.sub} />;
    case 'health':
      // Library health lives in Settings now
      return <SettingsView section="health" sub={view.sub} />;
    case 'playlists':
      return <PlaylistsView />;
    default:
      return <LibraryView key={JSON.stringify(view)} view={view} />;
  }
}

/** Progress of writing UUIDs, with a stop button. */
function UuidJobBar() {
  const job = useStore((s) => s.uuidJob);
  if (!job) return null;
  return (
    <div className="job-bar" role="status">
      <Icon name="tag" size={15} />
      <div className="job-text">
        <div>
          Writing UUIDs… {job.done.toLocaleString()} of {job.total.toLocaleString()}
        </div>
        {job.current && <div className="muted small ellipsis">{job.current}</div>}
        <div className="job-progress">
          <div style={{ width: (job.total ? (job.done / job.total) * 100 : 0) + '%' }} />
        </div>
      </div>
      <button className="btn small ghost" onClick={() => call('uuid.cancel', { job: job.job })}>
        Stop
      </button>
    </div>
  );
}

/** Progress of "find lyrics online" for several tracks, with a stop button. */
function LyricsJobBar() {
  const job = useStore((s) => s.lyricsJob);
  if (!job) return null;
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <div className="job-bar" role="status">
      <Icon name="lyrics" size={15} />
      <div className="job-text">
        <div>
          Finding lyrics… {job.done}/{job.total} · {job.found} found
          {job.notfound ? ` · ${job.notfound} not found` : ''}
        </div>
        {job.current && <div className="muted small ellipsis">{job.current}</div>}
        <div className="job-progress">
          <div style={{ width: pct + '%' }} />
        </div>
      </div>
      <button className="btn small ghost" onClick={() => call('lyrics.cancel', { job: job.job })}>
        Stop
      </button>
    </div>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <h1>Welcome to Mothtune</h1>
      <p>Add the folders that contain your music. Mothtune keeps your folder structure exactly as it is and never moves or renames files.</p>
      <button className="btn primary big" onClick={addFolders}>
        Add music folder
      </button>
      <button className="btn ghost" onClick={importBackup}>
        Import a backup…
      </button>
    </div>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const fatal = useStore((s) => s.fatal);
  const info = useStore((s) => s.info);
  const ui = useStore((s) => s.ui);
  const rightOpen = useStore((s) => s.rightOpen);
  const view = useStore((s) => s.view);
  const isEditor = location.hash.startsWith('#/editor');
  const isLyrics = location.hash.startsWith('#/lyrics');
  useShortcuts();
  useMediaSession(!isEditor && !isLyrics);

  useEffect(() => {
    document.body.classList.toggle('no-motion', !ui.motion);
  }, [ui.motion]);
  useEffect(() => {
    bridge.zoom?.(ui.zoom || 1);
  }, [ui.zoom]);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('window-transparent', !!ui.windowTransparent);
    const tint = Math.max(0, Math.min(1, ui.windowOpacity ?? 0.4));
    root.style.setProperty('--win-tint', String(tint));
    root.style.setProperty('--win-blur', `${Math.max(0, ui.windowBlurStrength ?? 24)}px`);
  }, [ui.windowTransparent, ui.windowOpacity, ui.windowBlurStrength]);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    bridge
      .win('appearance', {
        transparent: !!ui.windowTransparent,
        opacity: ui.windowOpacity,
        blur: !!ui.windowBlur,
        blurStrength: ui.windowBlurStrength,
      })
      .then((env) => {
        if (!cancelled) useStore.setState({ winEnv: env });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ready, ui.windowTransparent, ui.windowOpacity, ui.windowBlur, ui.windowBlurStrength]);

  if (isLyrics) {
    return (
      <div className="app editor-app" onContextMenu={appContextMenu}>
        <Backdrop />
        <TitleBar title="Find lyrics online" minimal />
        {ready ? <LyricsWindow /> : <div className="boot" />}
        <ModalHost />
        <MenuHost />
        <Toasts />
      </div>
    );
  }

  if (isEditor) {
    return (
      <div className="app editor-app" onContextMenu={appContextMenu}>
        <Backdrop />
        <TitleBar title="Edit metadata" minimal />
        {ready ? <EditorWindow /> : <div className="boot" />}
        <ModalHost />
        <MenuHost />
        <Toasts />
      </div>
    );
  }

  return (
    <div className="app" onContextMenu={appContextMenu} style={{ ['--right-w' as any]: rightOpen ? ui.rightWidth + 'px' : '0px', ['--side-w' as any]: ui.sidebarWidth + 'px' }}>
      <Backdrop />
      <TitleBar />
      {fatal ? (
        <div className="fatal">
          <h1>Something went wrong</h1>
          <p>{fatal}</p>
        </div>
      ) : !ready ? (
        <div className="boot">
          <span className="spinner big" />
        </div>
      ) : (
        <>
          <Sidebar />
          <main className="main" key={view.kind === 'settings' ? 'settings' : 'm'}>
            {info?.roots?.length === 0 && view.kind === 'folder' ? <Welcome /> : <Main />}
          </main>
          {rightOpen && <NowPlaying />}
          <PlayBar />
        </>
      )}
      <LyricsJobBar />
      <UuidJobBar />
      <ModalHost />
      <MenuHost />
      <Toasts />
    </div>
  );
}
