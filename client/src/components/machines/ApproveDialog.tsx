import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { ExternalLink, Fingerprint } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { ErrorNote, Muted } from '@/components/ui/Display';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api, ApiError } from '@/lib/api';
import { passkeyPromptDismissed, passkeysSupported } from '@/lib/passkeys';
import type { ControlQuestion, ControlReply, ControlTask } from '@/lib/types';
import styles from '@/components/machines/Approve.module.css';

/** No answer, or a 5xx from Wrkbench or its hosting, is not the same as "no": the request may have got through. */
export const failed = (error: unknown): string =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : 'Not known, look at the printer. Wrkbench did not answer, so it may or may not have happened.';

interface Asked {
  question: ControlQuestion;
  /** Printer control's own page, where passkeys are trusted. */
  page: string;
  approve: { id: string; challenge: string; site: string; passkeys: string[] } | null;
  hasPasskey: boolean;
}

export interface Approval {
  task: ControlTask;
  /** What saying yes and no are called. */
  yes: string;
  no: string;
  danger?: boolean;
}

interface ApproveDialogProps extends Approval {
  printerId: string;
  /** The job a print is for. */
  jobId?: string;
  /** What else to show with the question, such as choosing spools. */
  children?: (question: ControlQuestion) => ReactNode;
  onClose: () => void;
  onDone?: () => void;
}

/**
 * Asks for the person's passkey before something starts, stops, heats or moves filament. The question comes from
 * printer control, which has just looked at the printer, and it is also what checks the passkey.
 */
export function ApproveDialog({ printerId, jobId, task, yes, no, danger, children, onClose, onDone }: ApproveDialogProps) {
  const { wsPath } = useWorkspace();
  const navigate = useNavigate();
  const toast = useToast();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState('');
  const [offered, setOffered] = useState(false);
  const wanted = JSON.stringify(task);
  const path = wsPath(`/printers/${printerId}`)!;

  const ask = useCallback(
    async (current: () => boolean) => {
      setBusy(true);
      setProblem('');
      try {
        const answer = await api.put<Asked>(`${path}/ask`, { task: JSON.parse(wanted), jobId });
        if (current()) setAsked(answer);
      } catch (error) {
        if (!current()) return;
        setAsked((before) => before && { ...before, approve: null });
        // Asking never does anything to the printer, so there is no "not known" here.
        setProblem(error instanceof Error ? error.message : 'Something went wrong');
      }
      if (current()) setBusy(false);
    },
    [path, wanted, jobId],
  );
  useEffect(() => {
    let current = true;
    void ask(() => current);
    return () => {
      current = false;
    };
  }, [ask]);
  const again = () => void ask(() => true);

  const approve = async ({ id, challenge, site, passkeys }: NonNullable<Asked['approve']>) => {
    setBusy(true);
    setProblem('');
    try {
      const passkey = await startAuthentication({ optionsJSON: { challenge, rpId: site, userVerification: 'required', allowCredentials: passkeys.map((key) => ({ id: key, type: 'public-key' })) } });
      // One answer each: after this, trying again means asking again.
      setAsked((before) => before && { ...before, approve: null });
      try {
        const { result, message } = await api.put<ControlReply>(`${path}/approve`, { id, passkey });
        if (result === 'accepted') {
          toast(message);
          onClose();
          onDone?.();
          return;
        }
        setProblem(result === 'unknown' ? `Not known, look at the printer. ${message}` : message);
      } catch (error) {
        setProblem(failed(error));
      }
    } catch (error) {
      // Closing the device's own prompt is an answer too. The question stays open.
      if (!passkeyPromptDismissed(error)) setProblem('Your device could not use its passkey here. Nothing was sent.');
    }
    setBusy(false);
  };

  const offer = async () => {
    setBusy(true);
    setProblem('');
    try {
      await api.put(wsPath('/printer-control/passkeys')!, {});
      setOffered(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Something went wrong');
    }
    setBusy(false);
  };

  const question = asked?.question;
  const clear = question && question.problems.length === 0;
  const supported = passkeysSupported();
  return (
    <Modal
      title={question?.title ?? 'Asking the printer'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{no}</Button>
          {problem || (clear && offered && !asked.approve) ? (
            <Button variant="primary" onClick={again} disabled={busy}>{problem ? 'Try again' : 'I have trusted it'}</Button>
          ) : clear && asked.approve && supported ? (
            <Button variant={danger ? 'danger' : 'primary'} icon={Fingerprint} onClick={() => approve(asked.approve!)} disabled={busy}>{yes}</Button>
          ) : clear && supported && !asked.hasPasskey ? (
            <Button variant="primary" onClick={() => navigate('/settings?tab=account')}>Add a passkey</Button>
          ) : clear && supported && !asked.approve ? (
            <Button variant="primary" onClick={offer} disabled={busy}>Send my passkey</Button>
          ) : null}
        </>
      }
    >
      <div className={styles.approve}>
        {!question && !problem && <p role="status"><Muted>Looking at the printer first. This takes a few seconds.</Muted></p>}
        {question && question.lines.length > 0 && <ul className={styles.lines}>{question.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
        {question && children?.(question)}
        {question && question.checks.length > 0 && <ul className={styles.checks} aria-label="Check first">{question.checks.map((line) => <li key={line}>{line}</li>)}</ul>}
        {question?.problems.map((line) => <ErrorNote key={line}>{line.charAt(0).toUpperCase() + line.slice(1)}</ErrorNote>)}
        {clear && !problem && (
          !supported ? (
            <Muted>This needs a passkey, and this browser or address cannot use them.</Muted>
          ) : asked.approve ? (
            <Muted>You will be asked for your fingerprint, face or PIN.</Muted>
          ) : !asked.hasPasskey ? (
            <Muted>This needs a passkey: your fingerprint, face or PIN on this device. Add one in your account settings, then come back.</Muted>
          ) : offered ? (
            <>
              <p className={styles.said}>Your passkey has been sent. Now press <strong>Trust</strong> beside it on printer control&apos;s own page, which has its own password.</p>
              <a href={asked.page} target="_blank" rel="noreferrer noopener" className={styles.page}>Open printer control <ExternalLink size={15} aria-hidden /></a>
            </>
          ) : (
            <p className={styles.said}>Printer control does not trust your passkey yet. This is done once: send it from here, then trust it on printer control&apos;s own page.</p>
          )
        )}
        {problem && <ErrorNote>{problem}</ErrorNote>}
      </div>
    </Modal>
  );
}
