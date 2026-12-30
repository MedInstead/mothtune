// Writing UUIDs into tracks: the windows that explain what will happen and
// start the job. The engine does the work (engine/src/uuids.rs); its progress
// is shown by the job bar in App.tsx and the result in a message.
import { useEffect, useState } from 'react';
import { call } from './api';
import { finishedUuidJobs, useStore } from './store';
import { plural } from './format';
import { Modal, showModal, Toggle } from '../components/ui';

interface Plan {
  tag: string;
  ready: number;
  occupied: number;
  unavailable: number;
  examples: { text: string; count: number }[];
  elsewhere: { tag: string; ready: number; occupied: number }[];
  renew: number;
}

const errText = (e: any) => String(e?.message || e).replace(/^Error invoking remote method 'engine': (Error: )?/, '');

async function start(req: Record<string, unknown>) {
  const S = useStore.getState();
  try {
    const { job, total } = await call('uuid.assign', req);
    // small jobs may already be over: `uuid.done` has the last word
    if (!finishedUuidJobs.has(job)) useStore.setState({ uuidJob: { job, done: 0, total } });
  } catch (e: any) {
    S.toast(errText(e), 'error');
  }
}

function usePlan(req: Record<string, unknown>) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    call('uuid.plan', req).then(setPlan, (e) => setError(errText(e)));
  }, []);
  return { plan, error };
}

const fileIds = (ids: number[] | null) => (ids ? { file_ids: ids } : {});

/** Asks how, then gives tracks without a UUID one. `null` = the whole library. */
export function addUuids(ids: number[] | null) {
  showModal((close) => <AddUuids ids={ids} close={close} />);
}

function AddUuids({ ids, close }: { ids: number[] | null; close: () => void }) {
  const { plan, error } = usePlan(fileIds(ids));
  const [replace, setReplace] = useState(false);
  const [copy, setCopy] = useState(true);
  const navigate = useStore((s) => s.navigate);
  const n = plan ? plan.ready + (replace ? plan.occupied : 0) : 0;
  const from = plan?.elsewhere[0];
  const copies = from ? from.ready + (replace ? from.occupied : 0) : 0;
  const copying = copy && copies > 0;
  return (
    <Modal
      title="Add UUIDs"
      onClose={close}
      wide={560}
      footer={
        <>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!n}
            onClick={() => {
              close();
              start({ ...fileIds(ids), tag: plan!.tag, replace, copy_from: copying ? from!.tag : null });
            }}
          >
            {n ? `Write to ${plural(n, 'file')}` : 'Nothing to write'}
          </button>
        </>
      }
    >
      {error && <p className="warn">{error}</p>}
      {!plan && !error && <p className="muted">Checking the tracks…</p>}
      {plan && (
        <div className="uuid-dialog">
          <p>
            {n
              ? `${plural(n, 'track')} will get a UUID in the tag ${plan.tag}. Nothing else in the files changes, and ratings, play counts and playlists stay with the tracks.`
              : plan.occupied
                ? `The tag ${plan.tag} already holds other text in ${plan.occupied === 1 ? 'this track' : `all ${plan.occupied.toLocaleString()} tracks`}.`
                : 'None of these tracks can get a UUID right now.'}
          </p>
          {plan.occupied > 0 && (
            <div className="uuid-choice">
              <p>
                {plural(plan.occupied, 'track')} {plan.occupied === 1 ? 'has' : 'have'} other text in {plan.tag}, for example{' '}
                {plan.examples.slice(0, 3).map((e, i) => (
                  <span key={i}>
                    {i > 0 && ', '}“{e.text.length > 40 ? e.text.slice(0, 40) + '…' : e.text}”
                  </span>
                ))}
                . To keep it, choose a different tag for UUIDs.
              </p>
              <Toggle
                value={replace}
                onChange={setReplace}
                label="Replace this text with UUIDs"
                hint="It is removed from the files. Mothtune saves a list of the old text first."
              />
              <button
                className="btn small"
                onClick={() => {
                  close();
                  navigate({ kind: 'settings', section: 'identity' });
                }}
              >
                Choose another tag…
              </button>
            </div>
          )}
          {copies > 0 && (
            <div className="uuid-choice">
              <Toggle
                value={copy}
                onChange={setCopy}
                label={`Use the UUIDs from ${from!.tag} where there is one (${copies.toLocaleString()})`}
                hint={`Best if ${from!.tag} was your UUID tag before: ratings and play counts belong to those UUIDs. ${from!.tag} itself is not changed.`}
              />
            </div>
          )}
          {plan.tag.startsWith('MUSICBRAINZ') && !(copying && copies >= n) && n > 0 && (
            <p className="warn small">Other programs expect real MusicBrainz numbers in this tag. New UUIDs are not known to MusicBrainz, so another tag is a better choice.</p>
          )}
          {plan.unavailable > 0 && <p className="muted small">{plural(plan.unavailable, 'track')} can't be reached at the moment and will be left out.</p>}
          {n > 0 && (
            <p className="muted small">
              Is the same music on other devices? Do this on one device, then copy the files to the others. Otherwise a song gets a different UUID on each, and
              its play counts are not combined.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Gives tracks that share a UUID their own. `null` = every duplicate. */
export function renewUuids(ids: number[] | null) {
  showModal((close) => <RenewUuids ids={ids} close={close} />);
}

function RenewUuids({ ids, close }: { ids: number[] | null; close: () => void }) {
  const req = { ...fileIds(ids), renew: true };
  const { plan, error } = usePlan(req);
  return (
    <Modal
      title="Give duplicates their own UUID"
      onClose={close}
      wide={560}
      footer={
        <>
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!plan?.renew}
            onClick={() => {
              close();
              start({ ...req, tag: plan!.tag });
            }}
          >
            {plan && !plan.renew ? 'Nothing to write' : `Write to ${plural(plan?.renew ?? 0, 'file')}`}
          </button>
        </>
      }
    >
      {error && <p className="warn">{error}</p>}
      {!plan && !error && <p className="muted">Checking the tracks…</p>}
      {plan && !plan.renew && (
        <p>
          Nothing to change here. If the other file with the same UUID is missing, forget it under “Missing” instead, so that this one keeps its ratings and
          play counts.
        </p>
      )}
      {plan && plan.renew > 0 && (
        <div className="uuid-dialog">
          <p>
            {plural(plan.renew, 'file')} will get a new UUID in the tag {plan.tag}.
          </p>
          <p>
            One file of each group keeps the UUID it has, together with the ratings, play counts and playlist entries: a file that is not in your selection, or
            else the one that was added first. The others start again from zero.
          </p>
          <p className="muted small">Two copies of the same song can also keep sharing a UUID. They then share their rating and play count.</p>
        </div>
      )}
    </Modal>
  );
}
