// Small shared UI pieces: context menu, modal, prompt, stars, toasts, segmented control.
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { setAlertErrors, useStore } from '../lib/store';
import { Icon } from './Icon';

/**
 * Makes a clickable row reachable with Tab and usable with Enter. Space is left
 * alone on purpose: everywhere in the app it plays and pauses.
 */
export function pressable(run: () => void) {
  return {
    tabIndex: 0,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' || e.target !== e.currentTarget) return;
      e.preventDefault();
      run();
    },
  };
}

// ------------------------------------------------------------ context menu
export interface MenuItem {
  label?: string;
  icon?: string;
  run?: () => void;
  submenu?: MenuItem[];
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  hint?: string;
}

const useMenu = create<{ items: MenuItem[] | null; x: number; y: number; seq: number }>(() => ({ items: null, x: 0, y: 0, seq: 0 }));

export function openMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) {
  e.preventDefault?.();
  useMenu.setState((s) => ({ items, x: e.clientX, y: e.clientY, seq: s.seq + 1 }));
}

export function closeMenu() {
  useMenu.setState({ items: null });
}

interface Level {
  items: MenuItem[];
  /** Root: the click position. Submenus: the rect of the item that opened them. */
  x: number;
  y: number;
  anchor?: DOMRect;
}

const usable = (it: MenuItem) => !it.separator && !it.disabled;

// Every level is rendered as its own top-level panel (never nested inside the
// parent menu), so a submenu can never be clipped by, or positioned relative
// to, the menu that opened it.
export function MenuHost() {
  const { items, x, y, seq } = useMenu();
  const [levels, setLevels] = useState<Level[]>([]);
  const [hl, setHl] = useState<number[]>([]);
  const closeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setLevels(items ? [{ items, x, y }] : []);
    setHl([]);
  }, [items, seq]);

  const close = () => useMenu.setState({ items: null });

  const openSub = (level: number, index: number, el?: Element | null) => {
    clearTimeout(closeTimer.current);
    const it = levels[level]?.items[index];
    const target = el ?? document.querySelector(`.menu[data-level="${level}"] [data-index="${index}"]`);
    if (!it?.submenu || it.disabled || !target) return;
    const anchor = target.getBoundingClientRect();
    setLevels((ls) => [...ls.slice(0, level + 1), { items: it.submenu!, x: anchor.right + 2, y: anchor.top - 6, anchor }]);
  };
  const hover = (level: number, index: number, el: Element) => {
    setHl((h) => [...h.slice(0, level), index]);
    const it = levels[level].items[index];
    if (it.submenu && !it.disabled) openSub(level, index, el);
    else if (levels.length > level + 1) {
      // hover intent: moving diagonally towards a submenu must not close it
      clearTimeout(closeTimer.current);
      closeTimer.current = window.setTimeout(() => setLevels((ls) => ls.slice(0, level + 1)), 260);
    }
  };
  const run = (it: MenuItem) => {
    if (it.disabled || it.separator || it.submenu) return;
    close();
    it.run?.();
  };

  useEffect(() => {
    if (!items) return;
    const onDown = () => close();
    const key = (e: KeyboardEvent) => {
      const depth = levels.length - 1;
      if (depth < 0) return;
      const list = levels[depth].items;
      const cur = hl[depth] ?? -1;
      const step = (dir: number) => {
        for (let k = 1; k <= list.length; k++) {
          const i = (cur + dir * k + list.length * 2) % list.length;
          if (usable(list[i])) return i;
        }
        return cur;
      };
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // don't also close a dialog underneath
        if (depth > 0) setLevels((ls) => ls.slice(0, -1));
        else close();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const i = step(e.key === 'ArrowDown' ? 1 : -1);
        setHl((h) => [...h.slice(0, depth), i]);
      } else if (e.key === 'ArrowRight' && cur >= 0 && list[cur]?.submenu) {
        e.preventDefault();
        openSub(depth, cur);
        setHl((h) => [...h.slice(0, depth + 1), (list[cur].submenu ?? []).findIndex(usable)]);
      } else if (e.key === 'ArrowLeft' && depth > 0) {
        e.preventDefault();
        setLevels((ls) => ls.slice(0, -1));
        setHl((h) => h.slice(0, depth));
      } else if (e.key === 'Enter' && cur >= 0) {
        e.preventDefault();
        const it = list[cur];
        if (it.submenu) {
          openSub(depth, cur);
          setHl((h) => [...h.slice(0, depth + 1), (it.submenu ?? []).findIndex(usable)]);
        } else run(it);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('blur', onDown);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('blur', onDown);
      window.removeEventListener('keydown', key, true);
    };
  }, [items, levels, hl]);

  if (!items) return null;
  return (
    <div onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {levels.map((lv, level) => (
        <MenuPanel
          key={level + ':' + (lv.anchor ? `${lv.anchor.top},${lv.anchor.left}` : seq)}
          level={level}
          lv={lv}
          openIndex={levels[level + 1] ? hl[level] : undefined}
          highlight={hl[level]}
          onHover={hover}
          onEnterPanel={() => clearTimeout(closeTimer.current)}
          onRun={run}
        />
      ))}
    </div>
  );
}

function MenuPanel({ level, lv, highlight, openIndex, onHover, onEnterPanel, onRun }: {
  level: number;
  lv: Level;
  highlight?: number;
  openIndex?: number;
  onHover: (level: number, index: number, el: Element) => void;
  onEnterPanel: () => void;
  onRun: (it: MenuItem) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const W = window.innerWidth;
    const H = window.innerHeight;
    let nx = lv.x;
    let ny = lv.y;
    if (nx + r.width > W - 6) nx = lv.anchor ? lv.anchor.left - r.width - 4 : W - r.width - 6;
    if (ny + r.height > H - 6) ny = H - r.height - 6;
    setPos({ x: Math.max(6, nx), y: Math.max(6, ny) });
  }, [lv]);
  useEffect(() => {
    if (highlight == null) return;
    (ref.current?.querySelector(`[data-index="${highlight}"]`) as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);
  return (
    <div
      ref={ref}
      className="menu"
      data-level={level}
      role="menu"
      style={{ left: pos?.x ?? lv.x, top: pos?.y ?? lv.y, visibility: pos ? 'visible' : 'hidden' }}
      onMouseEnter={onEnterPanel}
    >
      {lv.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : (
          <div
            key={i}
            data-index={i}
            role="menuitem"
            aria-disabled={it.disabled || undefined}
            className={'menu-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '') + (openIndex === i ? ' open' : '') + (highlight === i ? ' hl' : '')}
            onMouseEnter={(e) => onHover(level, i, e.currentTarget)}
            onClick={(e) => {
              e.stopPropagation();
              onRun(it);
            }}
          >
            <span className="menu-icon">{it.checked ? <Icon name="check" size={14} /> : it.icon ? <Icon name={it.icon} size={14} /> : null}</span>
            <span className="menu-label">{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
            {it.submenu && <Icon name="chev" size={13} />}
          </div>
        ),
      )}
    </div>
  );
}

// ------------------------------------------------------------ modal
const useModal = create<{ stack: { id: number; node: ReactNode }[] }>(() => ({ stack: [] }));
let modalId = 1;

export function showModal(render: (close: () => void) => ReactNode): () => void {
  const id = modalId++;
  const close = () => useModal.setState((s) => ({ stack: s.stack.filter((m) => m.id !== id) }));
  useModal.setState((s) => ({ stack: [...s.stack, { id, node: render(close) }] }));
  return close;
}

export function ModalHost() {
  const stack = useModal((s) => s.stack);
  return (
    <>
      {stack.map((m) => (
        <div key={m.id} className="modal-backdrop">
          {m.node}
        </div>
      ))}
    </>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean | number }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal" style={{ width: typeof wide === 'number' ? wide : wide ? 860 : 480 }} role="dialog" aria-label={title}>
      <div className="modal-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <Icon name="x" />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </div>
  );
}

export function prompt(title: string, label: string, initial = '', okLabel = 'OK', opts: { allowEmpty?: boolean; multiline?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    showModal((close) => <PromptBody title={title} label={label} initial={initial} okLabel={okLabel} opts={opts} done={(v) => { close(); resolve(v); }} />);
  });
}

function PromptBody({ title, label, initial, okLabel, opts, done }: { title: string; label: string; initial: string; okLabel: string; opts: { allowEmpty?: boolean; multiline?: boolean }; done: (v: string | null) => void }) {
  const [v, setV] = useState(initial);
  const ok = opts.allowEmpty || !!v.trim();
  return (
    <Modal
      title={title}
      onClose={() => done(null)}
      footer={
        <>
          <button className="btn ghost" onClick={() => done(null)}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ok} onClick={() => done(v.trim())}>
            {okLabel}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{label}</span>
        {opts.multiline ? (
          <textarea autoFocus rows={4} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ok && done(v.trim())} />
        ) : (
          <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok && done(v.trim())} />
        )}
      </label>
    </Modal>
  );
}

export function confirmDialog(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    showModal((close) => (
      <Modal
        title={title}
        onClose={() => {
          close();
          resolve(false);
        }}
        footer={
          <>
            <button className="btn ghost" onClick={() => { close(); resolve(false); }}>
              Cancel
            </button>
            <button className={'btn ' + (danger ? 'danger' : 'primary')} autoFocus onClick={() => { close(); resolve(true); }}>
              {okLabel}
            </button>
          </>
        }
      >
        <p className="pre-wrap">{message}</p>
      </Modal>
    ));
  });
}

/** A simple list of problems (e.g. which files failed in a batch job). */
export function showErrors(title: string, lines: string[]) {
  showModal((close) => (
    <Modal title={title} onClose={close} wide={620} footer={<button className="btn primary" onClick={close}>Close</button>}>
      <pre className="small-pre">{lines.join('\n')}</pre>
    </Modal>
  ));
}
setAlertErrors(showErrors);

// ------------------------------------------------------------ stars
export function Stars({ value, onChange, size = 14 }: { value: number; onChange?: (v: number) => void; size?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value;
  return (
    <span className={'stars' + (onChange ? ' editable' : '')} onMouseLeave={() => setHover(null)}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          className={'star' + (i <= shown ? ' on' : '')}
          onMouseEnter={() => onChange && setHover(i)}
          onClick={(e) => {
            if (!onChange) return;
            e.stopPropagation();
            onChange(i === value ? 0 : i);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Icon name="star" size={size} />
        </span>
      ))}
    </span>
  );
}

// ------------------------------------------------------------ toasts
export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + (t.kind || '')}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'ok' ? 'check' : 'info'} size={16} />
          <span className="toast-text">{t.text}</span>
          {(t.count ?? 1) > 1 && <span className="toast-count">{t.count} times</span>}
          {t.action && (
            <button className="btn small" onClick={t.action.run}>
              {t.action.label}
            </button>
          )}
          <button className="icon-btn small" title="Dismiss" onClick={() => useStore.getState().dismissToast(t.id)}>
            <Icon name="x" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label?: string; icon?: string; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} aria-pressed={o.value === value} onClick={() => onChange(o.value)} title={o.title || o.label}>
          {o.icon && <Icon name={o.icon} size={15} />}
          {o.label && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ value, onChange, label, hint, name }: { value: boolean; onChange: (v: boolean) => void; label?: string; hint?: string; name?: string }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        {label && <span>{label}</span>}
        {hint && <small>{hint}</small>}
      </span>
      <button className={'toggle' + (value ? ' on' : '')} role="switch" aria-checked={value} aria-label={name ?? label} onClick={() => onChange(!value)}>
        <span />
      </button>
    </label>
  );
}

export function Slider({ value, min, max, step = 0.01, onChange, onCommit, format, label, width }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; onCommit?: (v: number) => void; format?: (v: number) => string; label?: string; width?: number }) {
  return (
    <label className="slider-row" style={{ width }}>
      {label && <span className="slider-label">{label}</span>}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--p' as any]: `${((value - min) / (max - min)) * 100}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      />
      {format && <span className="slider-value">{format(value)}</span>}
    </label>
  );
}
