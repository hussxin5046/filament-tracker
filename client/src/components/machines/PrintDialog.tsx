import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApproveDialog } from '@/components/machines/ApproveDialog';
import { CameraView } from '@/components/machines/CameraView';
import { Button } from '@/components/ui/Button';
import { Muted, SectionTitle, Swatch } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import type { PrinterState } from '@/lib/types';
import styles from '@/components/machines/Approve.module.css';

export interface Printer {
  name: string;
  state: PrinterState;
}

interface PrintDialogProps {
  file: string;
  plate: number;
  printers: Printer[];
  /** The job it is for, and what will be taken from stock for it. */
  job?: { id: string; charged: (grams: number) => string };
  onClose: () => void;
}

/** Printing one plate: which printer, which spool feeds each filament, a look at the plate, then the passkey. */
export function PrintDialog({ file, plate, printers, job, onClose }: PrintDialogProps) {
  const navigate = useNavigate();
  const [chosen, setChosen] = useState(printers.length === 1 ? printers[0] : null);
  const [slots, setSlots] = useState<Record<string, string>>({});

  if (!chosen) {
    return (
      <Modal title="Which printer?" onClose={onClose} footer={<Button onClick={onClose}>Cancel</Button>}>
        <div className={styles.approve}>
          {printers.map((printer) => (
            <Button key={printer.state.printerLinkId} block onClick={() => setChosen(printer)}>{printer.name}</Button>
          ))}
        </div>
      </Modal>
    );
  }
  return (
    <ApproveDialog
      printerId={chosen.state.printerLinkId} jobId={job?.id} task={{ do: 'print', file, plate, slots }} yes="Print" no="Cancel" onClose={onClose}
      // The copy and the start are followed there.
      onDone={() => navigate('/machines')}
    >
      {({ filaments, trays }) => (
        <>
          {filaments.length > 0 && (
            <div className={styles.slots}>
              <SectionTitle>Filament</SectionTitle>
              {filaments.map(({ id, material, colour, grams, slot }) => (
                <label key={id} className={styles.slot}>
                  {colour ? <Swatch color={colour} /> : <span />}
                  <span>{material ?? 'Unknown'} <Muted>{Math.round(grams)} g</Muted></span>
                  <Select aria-label={`Spool for filament ${id}`} value={slots[id] ?? slot ?? ''} onChange={(event) => setSlots({ ...slots, [id]: event.target.value })}>
                    {!(slots[id] ?? slot) && <option value="">Choose a spool</option>}
                    {trays.map((tray) => <option key={tray.slot} value={tray.slot}>{`${tray.label}: ${tray.material}`}</option>)}
                  </Select>
                </label>
              ))}
            </div>
          )}
          {job && <p className={styles.said}>{job.charged(filaments.reduce((sum, { grams }) => sum + grams, 0))}</p>}
          {chosen.state.camera && <CameraView printerId={chosen.state.printerLinkId} />}
        </>
      )}
    </ApproveDialog>
  );
}
