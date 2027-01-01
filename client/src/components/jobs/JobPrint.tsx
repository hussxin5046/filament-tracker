import { useState } from 'react';
import { Copy, FileBox, Play } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PrintDialog } from '@/components/machines/PrintDialog';
import { Thumbnail } from '@/components/machines/PrintThumbnail';
import { SlicedFileList, type Choice } from '@/components/machines/SlicedFileList';
import { Button } from '@/components/ui/Button';
import { Muted, SectionTitle } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { useAction } from '@/components/ui/Toast';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { usePrintReady } from '@/hooks/usePrinters';
import { api } from '@/lib/api';
import { formatDateTime, formatDuration, formatQuantity } from '@/lib/format';
import type { Catalog } from '@/hooks/useCatalog';
import type { Job, PrinterControlStatus, SlicedFile } from '@/lib/types';
import styles from '@/components/jobs/Jobs.module.css';

const open = (job: Job) => job.status === 'planned' || job.status === 'in_progress';

/** A job's sliced file: choosing it, printing it, and printing it again as a new job. Nothing without printer control. */
export function JobPrint({ job, catalog, onOpen }: { job: Job; catalog: Catalog; onOpen: (jobId: string) => void }) {
  const { canOperate } = useWorkspace();
  const { data: control } = useWsQuery<PrinterControlStatus>('/printer-control');
  // One job is one print: a file can be chosen until then.
  const waiting = open(job) && !job.printed;
  if (!canOperate || !(job.fileKey || (waiting && control?.files))) return null;
  return <ChosenFile job={job} catalog={catalog} online={control?.files ?? false} waiting={waiting} onOpen={onOpen} />;
}

function ChosenFile({ job, catalog, online, waiting, onOpen }: { job: Job; catalog: Catalog; online: boolean; waiting: boolean; onOpen: (jobId: string) => void }) {
  const { wsPath, workspace, money } = useWorkspace();
  const { run, busy } = useAction();
  const navigate = useNavigate();
  const ready = usePrintReady().filter((printer) => !job.machineId || printer.machineId === job.machineId);
  const { data } = useWsQuery<{ files: SlicedFile[] }>(online && job.fileKey ? '/printer-control/files' : null);
  const [choosing, setChoosing] = useState(false);
  const [printing, setPrinting] = useState(false);

  const file = data?.files.find(({ key }) => key === job.fileKey);
  const plate = file?.plates.find(({ index }) => index === job.plate);
  const grams = plate?.filaments.reduce((sum, filament) => sum + filament.grams, 0) ?? 0;
  const suited = ready.filter(({ state }) => state.modelName === plate?.printer);
  const price = workspace?.filamentPrice ?? 0;

  const choose = async ({ key, name, plate: index, seconds }: Choice) => {
    const body = { fileKey: key, fileName: name, plate: index, ...(seconds && !job.durationHours ? { durationHours: Math.round(seconds / 36) / 100 } : {}) };
    if (await run(() => api.patch(wsPath(`/jobs/${job.id}`)!, body), `${name} chosen`)) setChoosing(false);
  };
  const again = () =>
    run(async () => {
      const { name, machineId, durationHours, fileKey, fileName, plate: index, project } = job;
      const made = await api.post<Job>(wsPath('/jobs')!, { name, machineId, durationHours, fileKey, fileName, plate: index, projectId: project?.id ?? null });
      onOpen(made.id);
    }, 'New job made. Press Print when the plate is clear.');

  /** The same rule the server goes by when the print ends: a member's own entries win. */
  const charged = (used: number) => {
    const entered = job.source === 'printer' ? [] : job.usages;
    if (entered.length === 0) return `When it ends, the file's ${Math.round(used)} g comes off the stock linked to the slots chosen here.`;
    const own = entered.map((usage) => `${usage.item.name}${usage.quantity ? ` (${formatQuantity(usage.quantity, usage.item.unitId ? catalog.unitById.get(usage.item.unitId) : null)})` : ''}`).join(', ');
    return `When it ends, only what you entered on the job is taken from stock: ${own}. The file's ${Math.round(used)} g is not.`;
  };

  const why = !online
    ? 'Printer control is not connected, so this cannot be printed from here now.'
    : data && !file
      ? 'That file is no longer with printer control. Choose it again.'
      : file && ready.length === 0
        ? `${job.machine?.name ?? 'No printer'} cannot be started from here right now.`
        : '';
  return (
    <div>
      <SectionTitle>Sliced file</SectionTitle>
      <div className={styles.file}>
        {file?.picture && <Thumbnail path={`/printer-control/files/${file.key}/picture`} alt={`Plate of ${file.name}`} />}
        <div className={styles.fileBody}>
          {job.fileKey ? <strong>{job.fileName}</strong> : <Muted>Choose the file to print this job from here.</Muted>}
          {plate && (
            <Muted>
              {[
                file!.plateCount > 1 ? `Plate ${plate.index}` : '',
                plate.printer && `for ${plate.printer}`,
                plate.seconds ? `about ${formatDuration(plate.seconds * 1000)}` : '',
                `${Math.round(grams)} g`,
                price ? `about ${money((grams * price) / 1000)} of filament` : '',
              ].filter(Boolean).join(' · ')}
            </Muted>
          )}
          {waiting && job.approvedAt && <p>Approved {formatDateTime(job.approvedAt)}, and the printer has not been seen starting it yet. If it does not begin, look at the printer.</p>}
          {waiting && why && <Muted>{why}</Muted>}
          <div className={styles.fileActions}>
            {waiting && file && ready.length > 0 && <Button size="sm" variant="primary" icon={Play} onClick={() => setPrinting(true)}>Print</Button>}
            {waiting && online && <Button size="sm" icon={FileBox} onClick={() => setChoosing(true)}>{job.fileKey ? 'Change file' : 'Choose file'}</Button>}
            {!waiting && <Button size="sm" icon={Copy} onClick={again} disabled={busy}>Print again</Button>}
          </div>
        </div>
      </div>
      {choosing && (
        <Modal
          title="Choose a sliced file"
          size="lg"
          onClose={() => setChoosing(false)}
          footer={
            <>
              <Button onClick={() => navigate('/machines/files')}>Add a file</Button>
              <Button onClick={() => setChoosing(false)}>Cancel</Button>
            </>
          }
        >
          <SlicedFileList onChoose={choose} />
        </Modal>
      )}
      {printing && file && <PrintDialog file={job.fileKey} plate={job.plate} printers={suited.length ? suited : ready} job={{ id: job.id, charged }} onClose={() => setPrinting(false)} />}
    </div>
  );
}
