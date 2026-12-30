// Spectrum visualizer fed by the engine ("viz.frame", ~30 frames/s of
// log-spaced band levels 0..255). The engine only analyses audio while at
// least one Spectrum is on screen, the window is visible and it is enabled.
import { useEffect, useRef } from 'react';
import { call, on } from '../lib/api';
import { useStore } from '../lib/store';

let latest: number[] = [];
let latestAt = 0;
let mounted = 0;
let lastSent = '';

function sync() {
  const v = useStore.getState().ui.viz;
  const enabled = mounted > 0 && v.enabled && !document.hidden;
  const key = `${enabled}:${v.bars}`;
  if (key === lastSent) return;
  lastSent = key;
  call('viz.set', { enabled, bands: v.bars }).catch(() => (lastSent = ''));
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  on('viz.frame', (d) => {
    latest = d.b;
    latestAt = performance.now();
  });
  document.addEventListener('visibilitychange', sync);
  useStore.subscribe((s, prev) => {
    if (s.ui.viz !== prev.ui.viz) sync();
  });
  // a restarted engine starts with the feed off
  on('engine.restarting', () => {
    lastSent = '';
    setTimeout(sync, 2500);
  });
}

function accentColor(el: Element): string {
  const c = getComputedStyle(el).getPropertyValue('--accent').trim();
  return c || '#e8a33d';
}

export function Spectrum({ className = '', height }: { className?: string; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const viz = useStore((s) => s.ui.viz);
  const playing = useStore((s) => !!s.player?.playing);
  const motion = useStore((s) => s.ui.motion);
  const accent = useStore((s) => s.accent);

  useEffect(() => {
    install();
    mounted++;
    sync();
    return () => {
      mounted--;
      sync();
    };
  }, []);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext('2d')!;
    let raf = 0;
    let w = 0;
    let h = 0;
    let level = new Float32Array(viz.bars);
    let peak = new Float32Array(viz.bars);
    let peakV = new Float32Array(viz.bars);
    let color = accentColor(cv);
    let colorCheck = 0;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = cv.getBoundingClientRect();
      w = Math.max(1, Math.round(r.width * dpr));
      h = Math.max(1, Math.round(r.height * dpr));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
        // setting the size clears the picture
        if (!raf) raf = requestAnimationFrame(draw);
      }
    };
    const ro = new ResizeObserver(resize);
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (now - colorCheck > 1000) {
        color = accentColor(cv);
        colorCheck = now;
      }
      const n = viz.bars;
      if (level.length !== n) {
        level = new Float32Array(n);
        peak = new Float32Array(n);
        peakV = new Float32Array(n);
      }
      const fresh = now - latestAt < 250 && latest.length === n;
      let active = false;
      for (let i = 0; i < n; i++) {
        const target = fresh ? latest[i] / 255 : 0;
        // fast attack, smooth release
        level[i] = target > level[i] ? level[i] + (target - level[i]) * Math.min(1, dt * 28) : Math.max(target, level[i] - dt * 1.6);
        if (level[i] >= peak[i]) {
          peak[i] = level[i];
          peakV[i] = 0;
        } else {
          peakV[i] += dt * 2.2;
          peak[i] = Math.max(level[i], peak[i] - peakV[i] * dt);
        }
        if (level[i] > 0.002 || peak[i] > 0.002) active = true;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      const slot = w / n;
      const gap = Math.max(1, Math.min(slot * 0.28, 4 * (window.devicePixelRatio || 1)));
      const bw = Math.max(1, slot - gap);
      if (viz.style === 'line') {
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, color);
        grad.addColorStop(1, 'transparent');
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let i = 0; i < n; i++) {
          const x = (i + 0.5) * slot;
          const y = h - level[i] * h;
          if (i === 0) ctx.lineTo(0, y);
          const nx = (i + 1.5) * slot;
          const ny = h - (level[i + 1] ?? level[i]) * h;
          ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.lineWidth = Math.max(1, (window.devicePixelRatio || 1) * 1.5);
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = (i + 0.5) * slot;
          const y = h - level[i] * h;
          i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        const mirror = viz.style === 'mirror';
        const r = Math.min(bw / 2, 3 * (window.devicePixelRatio || 1));
        for (let i = 0; i < n; i++) {
          const x = i * slot + gap / 2;
          // at rest the bars stay as a line of dots, so the space reads as the spectrum
          const bh = Math.max(level[i] * h, 2 * (window.devicePixelRatio || 1));
          const y = mirror ? (h - bh) / 2 : h - bh;
          ctx.globalAlpha = 0.55 + level[i] * 0.45;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(x, y, bw, bh, r) : ctx.rect(x, y, bw, bh);
          ctx.fill();
          if (viz.peaks && !mirror && peak[i] > 0.01) {
            ctx.globalAlpha = 0.9;
            ctx.fillRect(x, h - peak[i] * h - 2, bw, 2);
          }
        }
        ctx.globalAlpha = 1;
      }
      // keep animating while sound is coming in or bars are still falling
      if (active || playing) raf = requestAnimationFrame(draw);
      else raf = 0;
    };
    resize();
    if (!raf) raf = requestAnimationFrame(draw);
    ro.observe(cv);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [viz.bars, viz.style, viz.peaks, playing, motion, accent]);

  return <canvas ref={ref} className={'spectrum ' + className} style={{ height, opacity: viz.opacity }} aria-hidden />;
}
