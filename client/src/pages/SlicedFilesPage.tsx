import { useRef } from 'react';
import { ArrowLeft, FileBox, FileUp } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { SlicedFileList } from '@/components/machines/SlicedFileList';
import { Button } from '@/components/ui/Button';
import { Card, EmptyState, ErrorNote, Meter, Muted, PageHeader, PageSkeleton } from '@/components/ui/Display';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { MAX_FILE, sendSlicedFile, useSlicedUpload } from '@/lib/slicedUpload';
import type { PrinterControlStatus } from '@/lib/types';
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
        <SlicedFileList />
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
