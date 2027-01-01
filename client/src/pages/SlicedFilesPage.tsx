import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, FileBox, FileUp, Play } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PrintDialog } from '@/components/machines/PrintDialog';
import { Thumbnail } from '@/components/machines/PrintThumbnail';
import { Button } from '@/components/ui/Button';
import { Card, EmptyState, ErrorNote, Meter, Muted, PageHeader, PageSkeleton, Swatch } from '@/components/ui/Display';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { usePrinterStates } from '@/hooks/usePrinters';
import { formatBytes, formatDateTime, formatDuration } from '@/lib/format';
import { refresh } from '@/lib/store';
import { MAX_FILE, sendSlicedFile, useSlicedUpload } from '@/lib/slicedUpload';
import type { Machine, PrinterControlStatus, SlicedFile } from '@/lib/types';
import styles from '@/components/machines/SlicedFiles.module.css';

/** The sliced files kept by the workspace's printer control program: what is in each, and adding one. */
export function SlicedFilesPage() {
  const { canOperate, wsPath } = useWorkspace();
  const { data: control, error } = useWsQuery<PrinterControlStatus>('/printer-control');
  const navigate = useNavigate();
  const toast = useToast();
  const upload = useSlicedUpload();
  const input = useRef<HTMLInputElement>(null);
  const sending = upload?.state === 'sending' || upload?.state === 'waiting';

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!control) return <PageSkeleton title="Sliced files" layout="list" count={4} />;

  const add = (file: File | undefined) => {
    if (!file) return;
    if (!/\.3mf$/i.test(file.name)) return toast('Choose a .3mf file, made with Export plate sliced file in Bambu Studio.', 'danger');
    if (file.size > MAX_FILE) return toast('That file is too big. The limit is 500 MB.', 'danger');
    void sendSlicedFile(wsPath('')!, file);
  };

  return (
    <>
      <PageHeader
        title="Sliced files"
        subtitle="Kept by the printer control program in your workshop, ready to print."
        actions={
          <>
            <Button icon={ArrowLeft} onClick={() => navigate('/machines')}>
              Machines
            </Button>
            {canOperate && control.files && (
              <Button variant="primary" icon={FileUp} onClick={() => input.current?.click()} disabled={sending}>
                Add file
              </Button>
            )}
          </>
        }
      />
      {/* No `accept` list: phones know no type for .3mf and would grey the files out. The name is checked instead. */}
      <input
        ref={input}
        type="file"
        aria-label="Sliced file"
        className={styles.input}
        onChange={(event) => {
          add(event.target.files?.[0]);
          event.target.value = '';
        }}
      />

      {upload && (
        <Card className={styles.upload}>
          <div className={styles.head}>
            <strong className={styles.name}>{upload.name}</strong>
            {sending && <Muted>{Math.floor((upload.sent / upload.bytes) * 100)} %</Muted>}
          </div>
          {sending && <Meter value={upload.sent} max={upload.bytes} label={`${upload.name} sent`} />}
          {upload.state === 'failed' ? (
            <ErrorNote>{`Not added. ${upload.message}`}</ErrorNote>
          ) : (
            <p role="status" className={styles.said}>
              {upload.state === 'done'
                ? `Added as ${upload.message}`
                : upload.state === 'waiting'
                  ? 'The connection dropped. Trying again from where it stopped.'
                  : upload.sent === upload.bytes
                    ? 'Checking the file.'
                    : 'Sending. Keep this page open until it is done.'}
            </p>
          )}
        </Card>
      )}

      {control.files ? (
        <FileList />
      ) : (
        <EmptyState icon={FileBox} title={control.online ? 'Printer control needs an update' : control.paired ? 'Printer control is offline' : 'Printer control is not connected'}>
          {control.online
            ? 'The version running in your workshop cannot take files from Wrkbench yet. Update it, then open this page again.'
            : control.paired
              ? 'The files are kept by the program in your workshop. Check that it is running.'
              : 'Sliced files are kept by the printer control program. An admin or owner can connect it in Settings, Printers.'}
        </EmptyState>
      )}
    </>
  );
}

function FileList() {
  const { wsPath, canOperate } = useWorkspace();
  const states = usePrinterStates();
  const { data: machines } = useWsQuery<Machine[]>('/machines');
  const [printing, setPrinting] = useState<{ file: string; plate: number; printer: string } | null>(null);
  // Every printer that could take a start now. Printer control itself says whether the file suits it.
  const ready = (canOperate ? (machines ?? []) : []).flatMap(({ id, name }) => {
    const state = states.get(id);
    return state?.canApprove && state.connection === 'live' ? [{ name, state }] : [];
  });
  const suited = ready.filter(({ state }) => state.modelName === printing?.printer);
  const { data, error } = useWsQuery<{ page: string; files: SlicedFile[] }>('/printer-control/files');
  const unread = data?.files.some((file) => !file.read) ?? false;
  const path = wsPath('/printer-control/files');
  // The program reads new files a few at a time, so ask again until it has read them all.
  useEffect(() => {
    if (!unread || !path) return;
    const timer = window.setTimeout(() => refresh(path), 1000);
    return () => window.clearTimeout(timer);
  }, [unread, path, data]);

  if (error && !data) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <p role="status"><Muted>Asking printer control for its files.</Muted></p>;
  if (data.files.length === 0) {
    return (
      <EmptyState icon={FileBox} title="No sliced files yet">
        In Bambu Studio, slice the plate and use Export plate sliced file. Then add the file here.
      </EmptyState>
    );
  }
  return (
    <>
      <ul className={styles.files}>
        {data.files.map((file) => (
          <li key={file.key}>
            <Card className={styles.file}>
              {file.picture && <Thumbnail path={`/printer-control/files/${file.key}/picture`} alt={`Plate of ${file.name}`} />}
              <div className={styles.body}>
                <strong className={styles.name}>{file.name}</strong>
                <Muted>{[formatBytes(file.bytes), `added ${formatDateTime(file.modified)}`].join(' · ')}</Muted>
                {!file.read && <Muted>Reading the file.</Muted>}
                {file.problem && <ErrorNote>{file.problem}</ErrorNote>}
                {file.plates.map((plate) => (
                  <div key={plate.index} className={styles.plate}>
                    <span>
                      {[
                        file.plateCount > 1 ? `Plate ${plate.index}` : '',
                        plate.printer && `for ${plate.printer}`,
                        plate.seconds ? `about ${formatDuration(plate.seconds * 1000)}` : '',
                        `${Math.round(plate.filaments.reduce((sum, { grams }) => sum + grams, 0))} g`,
                      ].filter(Boolean).join(' · ')}
                    </span>
                    <span className={styles.filaments}>
                      {plate.filaments.map((filament, index) => (
                        <span key={index} className={styles.filament}>
                          {filament.colour && <Swatch color={filament.colour} />}
                          {filament.material ?? 'Unknown'}
                        </span>
                      ))}
                    </span>
                    {ready.length > 0 && !file.problem && (
                      <Button size="sm" icon={Play} aria-label={`Print plate ${plate.index} of ${file.name}`} onClick={() => setPrinting({ file: file.key, plate: plate.index, printer: plate.printer })}>Print</Button>
                    )}
                  </div>
                ))}
                {file.plateCount > file.plates.length && <Muted>and {file.plateCount - file.plates.length} more plates</Muted>}
                {file.plates.length > 0 && (
                  <a href={`${data.page}/look/${encodeURIComponent(file.name)}`} target="_blank" rel="noreferrer noopener">
                    Look at every layer
                  </a>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {printing && (
        <PrintDialog
          file={printing.file} plate={printing.plate} onClose={() => setPrinting(null)}
          printers={suited.length ? suited : ready}
        />
      )}
    </>
  );
}
