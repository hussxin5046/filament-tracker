import { useEffect, useState } from 'react';
import { Check, FileBox, Play } from 'lucide-react';
import { PrintDialog } from '@/components/machines/PrintDialog';
import { Thumbnail } from '@/components/machines/PrintThumbnail';
import { Button } from '@/components/ui/Button';
import { Card, EmptyState, ErrorNote, Muted, Swatch } from '@/components/ui/Display';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { usePrintReady } from '@/hooks/usePrinters';
import { formatBytes, formatDateTime, formatDuration } from '@/lib/format';
import { refresh } from '@/lib/store';
import type { SlicedFile } from '@/lib/types';
import styles from '@/components/machines/SlicedFiles.module.css';

export interface Choice {
  key: string;
  name: string;
  plate: number;
  seconds: number | null;
}

/** What printer control has to print. Each plate can be printed, or chosen when `onChoose` is given. */
export function SlicedFileList({ onChoose }: { onChoose?: (choice: Choice) => void }) {
  const { wsPath, canOperate } = useWorkspace();
  const [printing, setPrinting] = useState<{ file: string; plate: number; printer: string } | null>(null);
  const printers = usePrintReady();
  const ready = canOperate ? printers : [];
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
                    {onChoose && !file.problem && (
                      <Button size="sm" icon={Check} aria-label={`Choose plate ${plate.index} of ${file.name}`} onClick={() => onChoose({ key: file.key, name: file.name, plate: plate.index, seconds: plate.seconds })}>Choose</Button>
                    )}
                    {!onChoose && ready.length > 0 && !file.problem && (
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
