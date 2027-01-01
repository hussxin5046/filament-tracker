import type { AlertKind } from '@/services/push';
import type { PrinterError, PrinterReading } from '@/integrations/types';
import { SPAGHETTI_CODES } from '@/integrations/bambu/hms';

/** What people are told when a printer needs them, worked out from two readings a few seconds apart. */
export interface PrinterAlert {
  /** Anyone who asked for one of these is told, once. */
  kinds: AlertKind[];
  title: string;
  body: string;
  codes: string[];
}

const SERIOUS: Array<PrinterError['severity']> = ['error', 'fatal'];
/** The printer's own word for a pause someone pressed. */
const PAUSED_BY_A_PERSON = '0300_8001';
const CANCELLED = ['0300_400C', '0500_400E'];
const busy = ({ phase }: PrinterReading) => phase === 'preparing' || phase === 'printing' || phase === 'paused';

/**
 * Null when there is nothing to tell. Only ever about a print: a fault on a printer that stands idle can wait until
 * someone looks. `quiet` holds the codes told a short while ago, for faults that come and go; `asked` says that the
 * pause was pressed in Wrkbench.
 */
export function alertFor(before: PrinterReading, now: PrinterReading, { machine, asked, quiet }: { machine: string; asked: boolean; quiet: (code: string) => boolean }): PrinterAlert | null {
  if (!busy(before) && !busy(now)) return null;
  const name = now.print?.name ?? before.print?.name ?? 'The print';
  const had = new Set(before.errors.map(({ code }) => code));
  const fresh = now.errors.filter(({ code }) => !had.has(code) && !quiet(code));
  const spaghetti = fresh.find(({ code }) => SPAGHETTI_CODES.has(code));
  const fault = fresh.find(({ severity }) => SERIOUS.includes(severity));
  const paused = now.phase === 'paused' && before.phase !== 'paused' && !asked && !now.errors.some(({ code }) => code === PAUSED_BY_A_PERSON);
  const stopped = now.phase === 'failed' && before.phase !== 'failed' && !now.errors.some(({ code }) => CANCELLED.includes(code));
  const codes = fresh.map(({ code }) => code);
  const because = (error: PrinterError | undefined) => (error ? ` ${error.message ?? `The printer shows ${error.code}.`}` : '');

  if (spaghetti) return { kinds: ['spaghetti', ...(paused ? ['paused' as const] : [])], title: `${machine} may be printing spaghetti`, body: `${name}${paused ? ' is paused' : ' is still printing'}. Look at the camera.`, codes };
  if (stopped) return { kinds: ['fault'], title: `The print on ${machine} failed`, body: `${name}.${because(fault)}`, codes };
  if (paused) return { kinds: ['paused', ...(fault ? ['fault' as const] : [])], title: `${machine} has paused`, body: `${name}.${because(fault ?? fresh[0])}`, codes };
  if (fault) return { kinds: ['fault'], title: `${machine} reports a fault`, body: `${name}.${because(fault)}`, codes };
  if (now.phase === 'finished' && busy(before)) return { kinds: ['finished'], title: `${machine} has finished`, body: `${name}.`, codes };
  return null;
}
