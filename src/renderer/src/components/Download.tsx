import { useEffect, useState } from 'react';
import type { DownloadFormat, DownloadProgress } from '../../../shared/ipc';
import { useKeys } from '../keys';
import { Modal, useUi } from '../ui';
import { Kbd } from '../shortcut-labels';
import { CAN } from '../platform';

const LABELS: Record<DownloadFormat, string> = { xlsx: 'Excel (.xlsx)', pdf: 'PDF (A4)', csv: 'CSV' };

/**
 * Download button for a list or report (Ctrl+Shift+D). request() gives the export request for
 * what the screen shows now; the file is made in the main process with progress.
 */
export function DownloadButton(props: { request: () => unknown; formats?: DownloadFormat[] }) {
  return CAN.download ? <DownloadButtonHere {...props} /> : null;
}

function DownloadButtonHere({ request, formats = ['xlsx', 'pdf'] }: { request: () => unknown; formats?: DownloadFormat[] }) {
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState<DownloadProgress | null>(null);

  useKeys({ 'ctrl+shift+d': () => setOpen(true) });
  useEffect(() => {
    if (open) window.shop.download.folder().then(setFolder);
  }, [open]);
  useEffect(() => window.shop.download.onProgress((p) => setBusy(p)), []);

  const run = async (format: DownloadFormat) => {
    setBusy({ stage: 'Starting', done: 0, total: 1 });
    const r = await window.shop.download.run(request(), format);
    setBusy(null);
    setOpen(false);
    if (!r.ok) {
      ui.toast(r.error, 'error');
      return;
    }
    const folder = r.path.replace(/[\\/][^\\/]*$/, '');
    ui.toast(`Saved to ${folder}: ${r.path.split(/[\\/]/).pop()} (${r.rows.toLocaleString('en-US')} rows)`, 'ok', [
      { label: 'Open folder', run: () => void window.shop.download.showFile(r.path) },
      { label: 'Open file', run: () => void window.shop.download.openFile(r.path) },
    ]);
  };

  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Download <Kbd>Ctrl+Shift+D</Kbd>
      </button>
      {open && (
        <Modal title="Download" onClose={() => !busy && setOpen(false)}>
          {busy ? (
            <div className="modal-body">
              <p>
                {busy.stage}
                {busy.total > 1 ? ` · ${busy.done.toLocaleString('en-US')} of ${busy.total.toLocaleString('en-US')}` : ''}…
              </p>
              <div className="progress">
                <div style={{ width: `${busy.total ? Math.floor((busy.done / busy.total) * 100) : 0}%` }} />
              </div>
              <p className="muted small">You can keep working; the file is made in the background.</p>
            </div>
          ) : (
            <div className="modal-body">
              <div className="download-choices">
                {formats.map((f, i) => (
                  <button key={f} type="button" className={i === 0 ? 'btn btn-primary btn-big' : 'btn btn-big'} autoFocus={i === 0} onClick={() => run(f)}>
                    {LABELS[f]}
                  </button>
                ))}
              </div>
              <p className="muted small">
                Saved in: <span className="mono">{folder}</span>{' '}
                <button type="button" className="btn btn-link" onClick={async () => setFolder(await window.shop.download.chooseFolder())}>
                  Change…
                </button>{' '}
                <button type="button" className="btn btn-link" onClick={() => void window.shop.download.showFile()}>
                  Open folder
                </button>
              </p>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
