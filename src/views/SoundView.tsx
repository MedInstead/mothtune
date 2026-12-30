// Sound: playback transitions, ReplayGain, parametric EQ and effects.
import { useEffect, useRef, useState } from 'react';
import { bridge, call } from '../lib/api';
import { useStore } from '../lib/store';
import { Icon } from '../components/Icon';
import { openMenu, prompt, Segmented, Slider, Toggle } from '../components/ui';

type Band = { kind: string; freq: number; gain: number; q: number; enabled: boolean };

const F10 = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const bands10 = (gains: number[]): Band[] =>
  F10.map((f, i) => ({ kind: i === 0 ? 'lowshelf' : i === 9 ? 'highshelf' : 'peak', freq: f, gain: gains[i] ?? 0, q: 1, enabled: true }));

export const BUILTIN_PRESETS: Record<string, { preamp: number; bands: Band[] }> = {
  Flat: { preamp: 0, bands: bands10([]) },
  'Bass boost': { preamp: -4, bands: bands10([5, 4, 3, 1.5, 0, 0, 0, 0, 0, 0]) },
  'Treble boost': { preamp: -4, bands: bands10([0, 0, 0, 0, 0, 0.5, 1.5, 3, 4, 4.5]) },
  'V-shape': { preamp: -4, bands: bands10([4, 3, 1.5, 0, -1.5, -1.5, 0, 1.5, 3, 4]) },
  Vocal: { preamp: -3, bands: bands10([-2, -1.5, -1, 0.5, 2, 3, 2.5, 1, 0, -1]) },
  Loudness: { preamp: -5, bands: bands10([5, 3.5, 1, 0, -1, 0, 0, 1, 3, 4]) },
  'Harman-ish headphones': { preamp: -5, bands: bands10([4.5, 3.5, 1.5, 0, -0.5, 0, 1.5, 2.5, -1, -3]) },
  Acoustic: { preamp: -2.5, bands: bands10([2, 2, 1.5, 0.5, 1, 1, 2, 2.5, 2, 1]) },
};

const KINDS = [
  { value: 'peak', label: 'Peak' },
  { value: 'lowshelf', label: 'Low shelf' },
  { value: 'highshelf', label: 'High shelf' },
  { value: 'lowpass', label: 'Low pass' },
  { value: 'highpass', label: 'High pass' },
];

function EqCurve({ eq }: { eq: any }) {
  const [pts, setPts] = useState<[number, number][]>([]);
  useEffect(() => {
    call('eq.curve', eq).then(setPts);
  }, [JSON.stringify(eq)]);
  // drawn at the real width, so labels and handles are never stretched
  const box = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(800);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(1, Math.round(e.contentRect.width))));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const H = 180;
  const x = (f: number) => (Math.log10(f / 20) / 3) * W;
  const y = (db: number) => H / 2 - (db / 15) * (H / 2 - 8);
  const d = pts.map(([f, db], i) => `${i ? 'L' : 'M'}${x(f).toFixed(1)},${y(Math.max(-15, Math.min(15, db))).toFixed(1)}`).join(' ');
  return (
    <svg className="eq-curve" ref={box} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {[-12, -6, 0, 6, 12].map((db) => (
        <g key={db}>
          <line x1={0} x2={W} y1={y(db)} y2={y(db)} className={db === 0 ? 'zero' : 'grid'} />
          <text x={4} y={y(db) - 3}>{db > 0 ? '+' + db : db} dB</text>
        </g>
      ))}
      {[50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => (
        <g key={f}>
          <line x1={x(f)} x2={x(f)} y1={0} y2={H} className="grid" />
          <text x={x(f) + 3} y={H - 4}>{f >= 1000 ? f / 1000 + 'k' : f}</text>
        </g>
      ))}
      {d && <path d={d + ` L${W},${H / 2} L0,${H / 2} Z`} className="area" />}
      {d && <path d={d} className="line" />}
      {eq.bands.map((b: Band, i: number) => b.enabled && <circle key={i} cx={x(b.freq)} cy={y(['lowpass', 'highpass'].includes(b.kind) ? 0 : b.gain)} r={5} className="node" />)}
    </svg>
  );
}

export function SoundView() {
  const cfg = useStore((s) => s.config);
  const setConfig = useStore((s) => s.setConfig);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const [eq, setEq] = useState<any>(cfg?.eq);
  const timer = useRef<number>(undefined);
  useEffect(() => setEq(cfg?.eq), [cfg?.eq]);
  if (!cfg || !eq) return null;
  const custom: Record<string, any> = (ui as any).eqPresets || {};

  const pushEq = (next: any) => {
    setEq(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setConfig({ eq: next }), 120);
  };
  const setBand = (i: number, patch: Partial<Band>) => pushEq({ ...eq, preset: 'Custom', bands: eq.bands.map((b: Band, k: number) => (k === i ? { ...b, ...patch } : b)) });
  const fx = cfg.fx;
  const setFx = (patch: any) => setConfig({ fx: { ...fx, ...patch } });

  const presetMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      ...Object.keys(BUILTIN_PRESETS).map((n) => ({ label: n, checked: eq.preset === n, run: () => pushEq({ ...eq, ...structuredClone(BUILTIN_PRESETS[n]), preset: n }) })),
      ...(Object.keys(custom).length ? [{ separator: true }] : []),
      ...Object.keys(custom).map((n) => ({
        label: n,
        checked: eq.preset === n,
        submenu: [
          { label: 'Load', run: () => pushEq({ ...eq, ...structuredClone(custom[n]), preset: n }) },
          { label: 'Rename…', run: async () => {
            const nn = await prompt('Rename preset', 'Name', n, 'Rename');
            if (!nn || nn === n) return;
            const next = { ...custom, [nn]: custom[n] };
            delete next[n];
            setUi({ eqPresets: next } as any);
            if (eq.preset === n) pushEq({ ...eq, preset: nn });
          } },
          { label: 'Overwrite with current', run: () => setUi({ eqPresets: { ...custom, [n]: { preamp: eq.preamp, bands: eq.bands } } } as any) },
          { label: 'Delete', danger: true, run: () => {
            const next = { ...custom };
            delete next[n];
            setUi({ eqPresets: next } as any);
          } },
        ],
      })),
      { separator: true },
      { label: 'Save current as preset…', icon: 'plus', run: async () => {
        const n = await prompt('Save EQ preset', 'Name', eq.preset === 'Custom' ? 'My preset' : eq.preset + ' (custom)', 'Save');
        if (!n) return;
        setUi({ eqPresets: { ...custom, [n]: { preamp: eq.preamp, bands: eq.bands } } } as any);
        pushEq({ ...eq, preset: n });
      } },
    ]);

  return (
    <div className="page sound-page">
      <div className="page-head">
        <div>
          <h1>Sound</h1>
          <p className="muted">Everything here applies instantly while you listen.</p>
        </div>
      </div>

      <section className="card-section">
        <div className="section-head">
          <h3>Transitions</h3>
        </div>
        <div className="settings-grid">
          <Toggle value={cfg.gapless} onChange={(v) => setConfig({ gapless: v })} label="Gapless playback" hint="Tracks follow each other sample-exactly, without silence." />
          {!cfg.gapless && <Slider label="Pause between tracks" min={0} max={5} step={0.1} value={cfg.gap_seconds} onChange={(v) => setConfig({ gap_seconds: v })} format={(v) => v.toFixed(1) + ' s'} />}
          <Toggle value={cfg.crossfade_enabled} onChange={(v) => setConfig({ crossfade_enabled: v })} label="Crossfade" hint="Independent of gapless: when off, gapless still applies." />
          {cfg.crossfade_enabled && (
            <>
              <Slider label="Crossfade duration" min={0.5} max={12} step={0.5} value={cfg.crossfade_seconds} onChange={(v) => setConfig({ crossfade_seconds: v })} format={(v) => v.toFixed(1) + ' s'} />
              <Toggle value={cfg.crossfade_skip_same_folder} onChange={(v) => setConfig({ crossfade_skip_same_folder: v })} label="Keep albums seamless" hint="No crossfade between consecutive tracks from the same folder (continuous albums, live recordings, mixes)." />
            </>
          )}
        </div>
      </section>

      <section className="card-section">
        <div className="section-head">
          <h3>ReplayGain</h3>
          <span className="grow" />
          <Toggle name="ReplayGain" value={cfg.replaygain_enabled} onChange={(v) => setConfig({ replaygain_enabled: v })} />
        </div>
        <div className={'settings-grid' + (cfg.replaygain_enabled ? '' : ' disabled')}>
          <label className="row">
            <span>Mode</span>
            <Segmented value={cfg.replaygain_mode} options={[{ value: 'track', label: 'Track gain' }, { value: 'album', label: 'Album gain' }]} onChange={(v) => setConfig({ replaygain_mode: v })} />
          </label>
          <Slider label="Preamp" min={-15} max={15} step={0.5} value={cfg.replaygain_preamp} onChange={(v) => setConfig({ replaygain_preamp: v })} format={(v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB'} />
          <Slider label="Files without ReplayGain" min={-15} max={15} step={0.5} value={cfg.replaygain_fallback} onChange={(v) => setConfig({ replaygain_fallback: v })} format={(v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB'} />
          <Toggle value={cfg.replaygain_prevent_clip} onChange={(v) => setConfig({ replaygain_prevent_clip: v })} label="Prevent clipping" hint="Limits the gain so the track's peak never exceeds full scale." />
        </div>
        <p className="muted small">Album gain uses the REPLAYGAIN_ALBUM_* values written by your tagger (and Opus R128 tags); missing album values fall back to track values.</p>
      </section>

      <section className="card-section">
        <div className="section-head">
          <h3>Parametric equalizer</h3>
          <button className="btn small ghost" onClick={presetMenu}>
            Preset: {eq.preset} <Icon name="chevDown" size={13} />
          </button>
          <span className="grow" />
          <Toggle name="Parametric equalizer" value={eq.enabled} onChange={(v) => pushEq({ ...eq, enabled: v })} />
        </div>
        <div className={eq.enabled ? '' : 'disabled'}>
          <EqCurve eq={eq} />
          <div className="eq-preamp">
            <Slider label="Preamp" min={-20} max={10} step={0.5} value={eq.preamp} onChange={(v) => pushEq({ ...eq, preamp: v })} format={(v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB'} />
          </div>
          <div className="eq-bands">
            <div className="eq-band head">
              <span />
              <span>Type</span>
              <span>Frequency</span>
              <span>Gain</span>
              <span>Q</span>
              <span />
            </div>
            {eq.bands.map((b: Band, i: number) => (
              <div key={i} className={'eq-band' + (b.enabled ? '' : ' off')}>
                <input type="checkbox" checked={b.enabled} onChange={(e) => setBand(i, { enabled: e.target.checked })} title="Enable band" />
                <select value={b.kind} onChange={(e) => setBand(i, { kind: e.target.value })}>
                  {KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </select>
                <span className="eq-num">
                  <input type="range" min={0} max={1} step={0.001} value={Math.log10(b.freq / 20) / 3} style={{ ['--p' as any]: (Math.log10(b.freq / 20) / 3) * 100 + '%' }} onChange={(e) => setBand(i, { freq: Math.round(20 * Math.pow(1000, Number(e.target.value))) })} />
                  <input type="number" value={b.freq} min={20} max={20000} onChange={(e) => setBand(i, { freq: Math.max(20, Math.min(20000, Number(e.target.value))) })} />
                  Hz
                </span>
                <span className="eq-num">
                  <input type="range" min={-15} max={15} step={0.1} value={b.gain} style={{ ['--p' as any]: ((b.gain + 15) / 30) * 100 + '%' }} disabled={['lowpass', 'highpass'].includes(b.kind)} onChange={(e) => setBand(i, { gain: Number(e.target.value) })} onDoubleClick={() => setBand(i, { gain: 0 })} />
                  <input type="number" step={0.1} value={b.gain} onChange={(e) => setBand(i, { gain: Number(e.target.value) })} />
                  dB
                </span>
                <span className="eq-num">
                  <input type="number" step={0.05} min={0.1} max={20} value={b.q} onChange={(e) => setBand(i, { q: Math.max(0.1, Number(e.target.value)) })} />
                </span>
                <button className="icon-btn small" onClick={() => pushEq({ ...eq, preset: 'Custom', bands: eq.bands.filter((_: any, k: number) => k !== i) })} title="Remove band">
                  <Icon name="x" size={13} />
                </button>
              </div>
            ))}
            <button className="btn small ghost" onClick={() => pushEq({ ...eq, preset: 'Custom', bands: [...eq.bands, { kind: 'peak', freq: 1000, gain: 0, q: 1, enabled: true }] })}>
              <Icon name="plus" size={13} /> Add band
            </button>
          </div>
        </div>
      </section>

      <section className="card-section">
        <div className="section-head">
          <h3>Effects</h3>
        </div>
        <div className="fx-grid">
          <div className={'fx' + (fx.widen_enabled ? ' on' : '')}>
            <Toggle value={fx.widen_enabled} onChange={(v) => setFx({ widen_enabled: v })} label="Stereo widening" />
            <Slider label="Width" min={0} max={2} step={0.05} value={fx.widen_amount} onChange={(v) => setFx({ widen_amount: v })} format={(v) => Math.round(v * 100) + '%'} />
          </div>
          <div className={'fx' + (fx.bass_enabled ? ' on' : '')}>
            <Toggle value={fx.bass_enabled} onChange={(v) => setFx({ bass_enabled: v })} label="Bass enhancement" />
            <Slider label="Boost" min={0} max={12} step={0.5} value={fx.bass_gain} onChange={(v) => setFx({ bass_gain: v })} format={(v) => '+' + v.toFixed(1) + ' dB'} />
            <Slider label="Below" min={40} max={250} step={5} value={fx.bass_freq} onChange={(v) => setFx({ bass_freq: v })} format={(v) => v + ' Hz'} />
            <Slider label="Harmonics" min={0} max={1} step={0.05} value={fx.bass_harmonics} onChange={(v) => setFx({ bass_harmonics: v })} format={(v) => Math.round(v * 100) + '%'} />
          </div>
          <div className={'fx' + (fx.comp_enabled ? ' on' : '')}>
            <Toggle value={fx.comp_enabled} onChange={(v) => setFx({ comp_enabled: v })} label="Dynamic range compression" />
            <Slider label="Threshold" min={-40} max={0} step={1} value={fx.comp_threshold} onChange={(v) => setFx({ comp_threshold: v })} format={(v) => v + ' dB'} />
            <Slider label="Ratio" min={1} max={10} step={0.5} value={fx.comp_ratio} onChange={(v) => setFx({ comp_ratio: v })} format={(v) => v + ':1'} />
            <Slider label="Attack" min={0.5} max={100} step={0.5} value={fx.comp_attack} onChange={(v) => setFx({ comp_attack: v })} format={(v) => v + ' ms'} />
            <Slider label="Release" min={10} max={1000} step={10} value={fx.comp_release} onChange={(v) => setFx({ comp_release: v })} format={(v) => v + ' ms'} />
            <Slider label="Makeup" min={0} max={12} step={0.5} value={fx.comp_makeup} onChange={(v) => setFx({ comp_makeup: v })} format={(v) => '+' + v + ' dB'} />
          </div>
          <div className={'fx' + (fx.conv_enabled ? ' on' : '')}>
            <Toggle value={fx.conv_enabled} onChange={(v) => setFx({ conv_enabled: v })} label="Convolution (room / headphone correction)" />
            <div className="row">
              <span className="ellipsis small">{fx.conv_path || 'No impulse response selected'}</span>
              <button className="btn small ghost" onClick={async () => {
                const f: string[] = await bridge.dialog('open', { title: 'Impulse response', filters: [{ name: 'Audio', extensions: ['wav', 'flac', 'aiff', 'aif'] }] });
                if (f[0]) setFx({ conv_path: f[0], conv_enabled: true });
              }}>
                Choose…
              </button>
            </div>
            <Slider label="Mix" min={0} max={1} step={0.05} value={fx.conv_mix} onChange={(v) => setFx({ conv_mix: v })} format={(v) => Math.round(v * 100) + '% wet'} />
            <Slider label="Gain" min={-24} max={12} step={0.5} value={fx.conv_gain} onChange={(v) => setFx({ conv_gain: v })} format={(v) => v + ' dB'} />
          </div>
        </div>
      </section>
    </div>
  );
}
