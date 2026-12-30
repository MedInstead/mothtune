// Right sidebar: current track information; double-click switches to lyrics.
import { useEffect, useMemo, useRef, useState } from 'react';
import { artUrl, call } from '../lib/api';
import { useStore } from '../lib/store';
import { useTrack } from '../lib/tracks';
import { fieldLabel, fieldRaw, fieldText, Presentation, styleFor } from '../lib/meta';
import { openEditor, rate, trackMenu } from '../lib/actions';
import { usePosition } from './PlayBar';
import { Icon } from './Icon';
import { Spectrum } from './Spectrum';
import { MenuItem, openMenu, Stars } from './ui';

export function NowPlaying() {
  const p = useStore((s) => s.player);
  const ui = useStore((s) => s.ui);
  const mode = useStore((s) => s.rightMode);
  const t = useTrack(p?.file_id);
  const toggle = () => useStore.setState({ rightMode: mode === 'info' ? 'lyrics' : 'info' });
  const rbMenu = (e: React.MouseEvent) => {
    if (e.defaultPrevented) return;
    const extra: MenuItem[] = [
      { label: mode === 'info' ? 'Show lyrics' : 'Show track information', icon: mode === 'info' ? 'lyrics' : 'info', run: toggle },
      { label: 'Hide right sidebar', icon: 'sidebar', run: () => useStore.setState({ rightOpen: false }) },
      { label: 'Sidebar layout & fields…', icon: 'gear', run: () => useStore.getState().navigate({ kind: 'settings', section: 'metadata' }) },
    ];
    if (p?.file_id && t) {
      const hit = (e.target as HTMLElement).closest('[data-field]') as HTMLElement | null;
      const tag = hit?.dataset.field && hit.dataset.value ? { field: hit.dataset.field, text: hit.dataset.value } : undefined;
      trackMenu(e, [p.file_id], { tag, extra });
    } else openMenu(e, extra);
  };

  return (
    <aside
      className="rightbar"
      onDoubleClick={(e) => !(e.target as HTMLElement).closest('button, input, .stars, a') && toggle()}
      onContextMenu={rbMenu}
      title="Double-click to switch between info and lyrics"
    >
      <div className="rb-tabs">
        <button className={mode === 'info' ? 'on' : ''} onClick={() => useStore.setState({ rightMode: 'info' })}>
          Now playing
        </button>
        <button className={mode === 'lyrics' ? 'on' : ''} onClick={() => useStore.setState({ rightMode: 'lyrics' })}>
          Lyrics
        </button>
      </div>
      {!p?.file_id ? (
        <div className="rb-empty">
          <Icon name="disc" size={56} />
          <p>Nothing playing</p>
          <small className="muted">Double-click any track to start.</small>
        </div>
      ) : mode === 'info' ? (
        <div className="rb-info" key={p.file_id}>
          <div className="rb-cover">
            <BigCover id={p.file_id} />
          </div>
          {ui.viz.enabled && ui.viz.inNowPlaying && <Spectrum className="rb-spectrum" height={p.playing ? 52 : 10} />}
          <div className="rb-lines">
            {ui.presentation.sidebar.map((line, i) => {
              const parts = line.map((f) => ({ f, text: fieldText(t, f) })).filter((x) => x.text);
              if (!parts.length) return null;
              return (
                <div key={i} className="rb-line">
                  {parts.map((x, j) => (
                    <span key={x.f}>
                      {j > 0 && <span className="meta-sep">{ui.presentation.separator}</span>}
                      <span style={styleFor(ui.presentation, 'sidebar', x.f)} data-field={x.f} data-value={fieldRaw(t, x.f)}>
                        {x.text}
                      </span>
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
          {ui.ratingsEnabled && t && (
            <div className="rb-rating">
              <Stars value={t.rating} onChange={(v) => rate([t.id], v)} size={18} />
            </div>
          )}
          <dl className="rb-details">
            {ui.presentation.sidebarDetails.map((f) => {
              const v = fieldText(t, f);
              if (!v) return null;
              return (
                <div key={f}>
                  <dt>{fieldLabel(f)}</dt>
                  <dd style={detailStyle(ui.presentation, f)} data-field={f} data-value={fieldRaw(t, f)}>
                    {v}
                  </dd>
                </div>
              );
            })}
          </dl>
          {t && t.status !== 0 && <p className="warn small">This file is currently unavailable.</p>}
        </div>
      ) : (
        <Lyrics fileId={p.file_id} />
      )}
    </aside>
  );
}

/** One size and brightness for the whole list, unless set for the right sidebar itself. */
function detailStyle(p: Presentation, f: string): React.CSSProperties {
  const css = styleFor(p, 'sidebar', f);
  const own = p.areaStyles.sidebar?.[f];
  if (own?.opacity == null) delete css.opacity;
  if (own?.size == null) delete css.fontSize;
  return css;
}

function BigCover({ id }: { id: number }) {
  const [ok, setOk] = useState(true);
  const t = useTrack(id);
  useEffect(() => setOk(true), [id]);
  return ok ? (
    <img src={artUrl(id, 'full') + (t ? `?v=${t.size}-${t.pictures}` : '')} alt="" draggable={false} onError={() => setOk(false)} />
  ) : (
    <div className="cover-empty big">
      <Icon name="disc" size={80} />
    </div>
  );
}

function Lyrics({ fileId }: { fileId: number }) {
  const [data, setData] = useState<any>(null);
  const lib = useStore((s) => s.libVersion);
  const size = useStore((s) => s.ui.lyricsSize);
  const pos = usePosition();
  const box = useRef<HTMLDivElement>(null);
  const [userScroll, setUserScroll] = useState(0);
  useEffect(() => {
    setData(null);
    call('lyrics.get', { file_id: fileId }).then(setData);
  }, [fileId, lib]);
  const lines: [number, string][] = data?.lines || [];
  const cur = useMemo(() => {
    let c = -1;
    for (let i = 0; i < lines.length; i++) if (lines[i][0] <= pos + 0.15) c = i;
    return c;
  }, [lines, Math.floor(pos * 10)]);
  useEffect(() => {
    if (Date.now() - userScroll < 4000) return;
    const el = box.current?.querySelector('.lyr.cur') as HTMLElement | null;
    if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight * 0.38, behavior: 'smooth' });
  }, [cur]);

  if (!data) return <div className="rb-lyrics loading" />;
  if (!data.found)
    return (
      <div className="rb-empty">
        <Icon name="lyrics" size={44} />
        <p>No embedded lyrics</p>
        <button className="btn" onClick={() => openEditor([fileId], 'lyrics')}>
          <Icon name="globe" size={15} /> Search online
        </button>
      </div>
    );
  return (
    <div className="rb-lyrics" ref={box} style={{ fontSize: size }} onWheel={() => setUserScroll(Date.now())}>
      {data.synced ? (
        lines.map(([tm, text], i) => (
          <div
            key={i}
            className={'lyr' + (i === cur ? ' cur' : i < cur ? ' past' : '')}
            onClick={() => call('player.seek', { position: tm })}
          >
            {text || '♪'}
          </div>
        ))
      ) : (
        <div className="lyr-plain">{data.text}</div>
      )}
      <div className="lyr-foot">
        <button className="btn small ghost" onClick={() => openEditor([fileId], 'lyrics')}>
          Edit or replace lyrics…
        </button>
      </div>
    </div>
  );
}
