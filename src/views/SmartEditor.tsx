import { useEffect, useState } from 'react';
import { call } from '../lib/api';
import { useStore } from '../lib/store';
import { DISPLAY_FIELDS } from '../lib/meta';
import { cleanGroup, ConditionBuilder, Group } from '../components/ConditionBuilder';
import { Modal, showModal } from '../components/ui';
import { Icon } from '../components/Icon';

export function editSmartPlaylist(pl: any | null, initial?: { filter: any; sort: any[]; limit: number | null }) {
  showModal((close) => <SmartEditor pl={pl} initial={initial} close={close} />);
}

function SmartEditor({ pl, initial, close }: { pl: any | null; initial?: any; close: () => void }) {
  const rule = pl?.rule ?? initial ?? {};
  const [name, setName] = useState(pl?.name ?? 'Smart playlist');
  const [filter, setFilter] = useState<Group>(rule.filter?.items ? rule.filter : { op: 'and', items: [{ field: 'rating', cmp: 'gte', value: 4 }] });
  const [sort, setSort] = useState<{ field: string; desc: boolean }[]>(rule.sort ?? []);
  const [limit, setLimit] = useState<number | ''>(rule.limit ?? '');
  const [count, setCount] = useState<number | null>(null);

  const ruleObj = () => ({ filter: cleanGroup(filter), sort, limit: limit === '' ? null : limit });
  useEffect(() => {
    const t = setTimeout(async () => {
      const r = ruleObj();
      const ids = await call('library.query', { scope: { kind: 'all' }, filter: r.filter, sort: r.sort, limit: r.limit });
      setCount(ids.length);
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(filter), JSON.stringify(sort), limit]);

  const save = async () => {
    if (pl) await call('playlists.update', { id: pl.id, name, rule: ruleObj() });
    else {
      const id = await call('playlists.create', { name, kind: 'smart', rule: ruleObj() });
      useStore.getState().navigate({ kind: 'playlist', id });
    }
    close();
  };

  return (
    <Modal
      title={pl ? 'Edit smart playlist' : 'New smart playlist'}
      onClose={close}
      wide
      footer={
        <>
          <span className="muted grow">{count == null ? '' : `${count.toLocaleString()} tracks match right now`}</span>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <ConditionBuilder value={filter} onChange={setFilter} />
      <div className="smart-opts">
        <div className="smart-sort">
          <span>Sort by</span>
          {sort.map((s, i) => (
            <span key={i} className="chip">
              <select value={s.field} onChange={(e) => setSort(sort.map((x, k) => (k === i ? { ...x, field: e.target.value } : x)))}>
                {DISPLAY_FIELDS.filter((f) => f.sortField).map((f) => (
                  <option key={f.name} value={f.sortField}>
                    {f.label}
                  </option>
                ))}
              </select>
              <button className="icon-btn small" title={s.desc ? 'Descending' : 'Ascending'} onClick={() => setSort(sort.map((x, k) => (k === i ? { ...x, desc: !x.desc } : x)))}>
                <Icon name={s.desc ? 'down' : 'up'} size={12} />
              </button>
              <button className="icon-btn small" onClick={() => setSort(sort.filter((_, k) => k !== i))}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
          <button className="btn small ghost" onClick={() => setSort([...sort, { field: 'playcount', desc: true }])}>
            <Icon name="plus" size={13} /> Sort key
          </button>
          {!sort.length && <span className="muted small">folder order</span>}
        </div>
        <label className="inline">
          Limit to
          <input type="number" min={1} value={limit} placeholder="all" onChange={(e) => setLimit(e.target.value === '' ? '' : Math.max(1, Number(e.target.value)))} style={{ width: 90 }} />
          tracks
        </label>
      </div>
    </Modal>
  );
}
