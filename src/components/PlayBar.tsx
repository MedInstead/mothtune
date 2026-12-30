import { useEffect, useRef, useState } from 'react';
import { call } from '../lib/api';
import { useStore } from '../lib/store';
import { useTrack } from '../lib/tracks';
import { fieldText } from '../lib/meta';
import { fmtTime } from '../lib/format';
import { queueAdd, trackMenu } from '../lib/actions';
import { Icon } from './Icon';
import { Cover } from './TrackView';
import { openMenu } from './ui';
import { QueuePanel } from './QueuePanel';
import { SignalPath } from './SignalPath';

/** Smoothly interpolated playback position. */
export function usePosition(): number {
  const p = useStore((s) => s.player);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!p?.playing) return;
    let raf = 0;
    const loop = () => {
      tick((x) => x + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [p?.playing]);
  if (!p) return 0;
  if (!p.playing) return p.position;
  return Math.min(p.duration || Infinity, p.position + (Date.now() - p.ts) / 1000);
}

function Seek() {
  const p = useStore((s) => s.player);
  const pos = usePosition();
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const dur = p?.duration || 0;
  const frac = dur ? (drag ?? pos) / dur : 0;
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * dur;
  };
  const seek = (t: number) => {
    const to = Math.max(0, Math.min(dur, t));
    call('player.seek', { position: to });
    // optimistic update for a snappy seek bar
    useStore.setState((s) => (s.player ? { player: { ...s.player, position: to, ts: Date.now() } } : {}));
  };
  return (
    <div
      className={'seek' + (drag != null ? ' dragging' : '')}
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={Math.floor(dur)}
      aria-valuenow={Math.floor(drag ?? pos)}
      aria-valuetext={`${fmtTime(drag ?? pos)} of ${fmtTime(dur)}`}
      aria-disabled={!dur || undefined}
      onKeyDown={(e) => {
        if (!dur || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        const to = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? pos + 5 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? pos - 5 : e.key === 'Home' ? 0 : null;
        if (to == null) return;
        e.preventDefault();
        seek(to);
      }}
      onPointerDown={(e) => {
        if (!dur) return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        setDrag(at(e.clientX));
      }}
      onPointerMove={(e) => {
        if (!dur) return;
        const r = ref.current!.getBoundingClientRect();
        setHover({ x: e.clientX - r.left, t: at(e.clientX) });
        if (drag != null) setDrag(at(e.clientX));
      }}
      onPointerLeave={() => setHover(null)}
      onPointerUp={(e) => {
        if (drag == null) return;
        const t = at(e.clientX);
        setDrag(null);
        seek(t);
      }}
    >
      <div className="seek-track">
        <div className="seek-fill" style={{ width: `${frac * 100}%` }} />
        <div className="seek-knob" style={{ left: `${frac * 100}%` }} />
      </div>
      {hover && dur > 0 && (
        <div className="seek-tip" style={{ left: hover.x }}>
          {fmtTime(hover.t)}
        </div>
      )}
    </div>
  );
}

function Volume() {
  const cfg = useStore((s) => s.config);
  const setConfig = useStore((s) => s.setConfig);
  const [v, setV] = useState<number>(cfg?.volume ?? 0.8);
  useEffect(() => setV(cfg?.volume ?? 0.8), [cfg?.volume]);
  const muted = cfg?.muted;
  const timer = useRef<number>(undefined);
  const change = (x: number) => {
    setV(x);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setConfig({ volume: x, muted: false }), 40);
  };
  return (
    <div
      className="volume"
      onWheel={(e) => change(Math.max(0, Math.min(1, v - Math.sign(e.deltaY) * 0.04)))}
      title={`Volume ${Math.round(v * 100)}%`}
    >
      <button className="icon-btn" onClick={() => setConfig({ muted: !muted })} aria-label="Mute">
        <Icon name={muted || v === 0 ? 'mute' : v < 0.5 ? 'vol1' : 'vol'} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={muted ? 0 : v}
        style={{ ['--p' as any]: `${(muted ? 0 : v) * 100}%` }}
        onChange={(e) => change(Number(e.target.value))}
        aria-label="Volume"
      />
    </div>
  );
}

export function PlayBar() {
  const p = useStore((s) => s.player);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const queueOpen = useStore((s) => s.queueOpen);
  const rightMode = useStore((s) => s.rightMode);
  const rightOpen = useStore((s) => s.rightOpen);
  const t = useTrack(p?.file_id);
  const pos = usePosition();
  const [showSignal, setShowSignal] = useState(false);

  const setMode = (patch: any) => call('queue.setMode', patch).then((st) => useStore.setState({ player: { ...st, ts: Date.now() } }));
  const repeatNext = { off: 'queue', queue: 'track', track: 'off' } as const;

  const control = (id: string) => {
    switch (id) {
      case 'shuffle':
        return (
          <button key={id} className={'icon-btn mode' + (p?.shuffle ? ' on' : '')} onClick={() => setMode({ shuffle: !p?.shuffle })} title={p?.shuffle ? 'Shuffle on' : 'Shuffle off'}>
            <Icon name="shuffle" />
          </button>
        );
      case 'prev':
        return (
          <button key={id} className="icon-btn" onClick={() => call('player.prev')} title="Previous">
            <Icon name="prev" size={20} />
          </button>
        );
      case 'play':
        return (
          <button key={id} className="play-btn" onClick={() => call('player.toggle')} title={p?.playing ? 'Pause' : 'Play'}>
            <Icon name={p?.playing ? 'pause' : 'play'} size={22} />
          </button>
        );
      case 'next':
        return (
          <button key={id} className="icon-btn" onClick={() => call('player.next')} title="Next">
            <Icon name="next" size={20} />
          </button>
        );
      case 'stop':
        return (
          <button key={id} className="icon-btn" onClick={() => call('player.stop')} title="Stop">
            <Icon name="stop" size={16} />
          </button>
        );
      case 'repeat':
        return (
          <button
            key={id}
            className={'icon-btn mode' + (p && p.repeat !== 'off' ? ' on' : '')}
            onClick={() => setMode({ repeat: repeatNext[p?.repeat ?? 'off'] })}
            title={p?.repeat === 'track' ? 'Repeat track' : p?.repeat === 'queue' ? 'Repeat queue' : 'Play queue once'}
          >
            <Icon name={p?.repeat === 'track' ? 'repeat1' : 'repeat'} />
          </button>
        );
      case 'elapsed':
        return (
          <span key={id} className="time">
            {fmtTime(pos)}
          </span>
        );
      case 'remaining':
        return (
          <span key={id} className="time">
            {p?.duration ? '-' + fmtTime(Math.max(0, p.duration - pos)) : fmtTime(0)}
          </span>
        );
      case 'seek':
        return <Seek key={id} />;
      case 'playnext':
        return (
          <button key={id} className="icon-btn" onClick={() => queueAdd(useStore.getState().selection, true)} title="Play selected tracks next">
            <Icon name="playnext" />
          </button>
        );
      case 'queue':
        return (
          <button key={id} className={'icon-btn' + (queueOpen ? ' on' : '')} onClick={() => useStore.setState({ queueOpen: !queueOpen })} title="Queue">
            <Icon name="queue" />
          </button>
        );
      case 'lyrics':
        return (
          <button
            key={id}
            className={'icon-btn' + (rightOpen && rightMode === 'lyrics' ? ' on' : '')}
            onClick={() => useStore.setState(rightOpen && rightMode === 'lyrics' ? { rightMode: 'info' } : { rightMode: 'lyrics', rightOpen: true })}
            title="Lyrics"
          >
            <Icon name="lyrics" />
          </button>
        );
      case 'info':
        return (
          <button key={id} className={'icon-btn' + (rightOpen ? ' on' : '')} onClick={() => useStore.setState({ rightOpen: !rightOpen })} title="Track information">
            <Icon name="sidebar" />
          </button>
        );
      case 'volume':
        return <Volume key={id} />;
      case 'output':
        return (
          <button key={id} className={'icon-btn' + (showSignal ? ' on' : '')} onClick={() => setShowSignal(!showSignal)} title="Signal path">
            <Icon name="waves" />
          </button>
        );
      default:
        return null;
    }
  };

  const visible = ui.playbar.filter((c) => c.visible);
  const transport = new Set(['shuffle', 'prev', 'play', 'next', 'repeat', 'stop']);
  // group: transport controls / seek area / the rest
  const groups: string[][] = [];
  for (const c of visible) {
    const kind = transport.has(c.id) ? 't' : ['seek', 'elapsed', 'remaining'].includes(c.id) ? 's' : 'o';
    const last = groups[groups.length - 1];
    if (last && (last as any).kind === kind) last.push(c.id);
    else {
      const g: any = [c.id];
      g.kind = kind;
      groups.push(g);
    }
  }

  const barMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void }) =>
    openMenu(e, [
      ...ui.playbar.map((c) => ({
        label: controlLabel(c.id),
        checked: c.visible,
        run: () => setUi({ playbar: ui.playbar.map((x) => (x.id === c.id ? { ...x, visible: !x.visible } : x)) }),
      })),
      { separator: true },
      { label: 'Spectrum', checked: ui.viz.enabled && ui.viz.inPlaybar, run: () => setUi({ viz: ui.viz.enabled && ui.viz.inPlaybar ? { ...ui.viz, inPlaybar: false } : { ...ui.viz, enabled: true, inPlaybar: true } }) },
      { label: 'Spectrum style', disabled: !ui.viz.enabled, submenu: (['bars', 'mirror', 'line'] as const).map((st) => ({ label: st[0].toUpperCase() + st.slice(1), checked: ui.viz.style === st, run: () => setUi({ viz: { ...ui.viz, style: st } }) })) },
      { separator: true },
      { label: 'Customize & rearrange…', icon: 'gear', run: () => useStore.getState().navigate({ kind: 'settings', section: 'playbar' }) },
    ]);

  return (
    <footer
      className="playbar"
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        barMenu(e);
      }}
    >
      {ui.viz.enabled && ui.viz.inPlaybar && <Spectrum className="pb-spectrum" />}
      <div
        className="np-mini"
        onDoubleClick={() => useStore.setState({ rightOpen: true, rightMode: 'info' })}
        onContextMenu={(e) => {
          e.stopPropagation();
          const id = p?.file_id;
          if (id) {
            trackMenu(e, [id], {
              extra: [
                { label: 'Show track information', icon: 'sidebar', run: () => useStore.setState({ rightOpen: true, rightMode: 'info' }) },
                { label: 'Show lyrics', icon: 'lyrics', run: () => useStore.setState({ rightOpen: true, rightMode: 'lyrics' }) },
                { separator: true },
                { label: 'Playback bar options', icon: 'sliders', submenu: ui.playbar.map((c) => ({ label: controlLabel(c.id), checked: c.visible, run: () => setUi({ playbar: ui.playbar.map((x) => (x.id === c.id ? { ...x, visible: !x.visible } : x)) }) })) },
              ],
            });
          } else barMenu(e);
        }}
      >
        <Cover id={p?.file_id} size={52} />
        <div className="np-mini-text">
          <div className="np-title">{t ? fieldText(t, 'title') : p?.file_id ? '…' : 'Nothing playing'}</div>
          <div className="np-artist">{t ? fieldText(t, 'artist') : ''}</div>
        </div>
      </div>
      <div className="pb-controls">
        {groups.map((g: any, i) => (
          <div key={i} className={'pb-group pb-' + g.kind}>
            {g.map(control)}
          </div>
        ))}
      </div>
      {queueOpen && <QueuePanel onClose={() => useStore.setState({ queueOpen: false })} />}
      {showSignal && <SignalPath onClose={() => setShowSignal(false)} />}
    </footer>
  );
}

import { ALL_CONTROLS } from '../lib/store';
import { Spectrum } from './Spectrum';
export const controlLabel = (id: string) => ALL_CONTROLS.find((c) => c.id === id)?.label ?? id;
