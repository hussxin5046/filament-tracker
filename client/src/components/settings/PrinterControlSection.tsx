import { useEffect, useState } from 'react';
import { KeyRound, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Badge, ErrorNote, Muted, SectionTitle } from '@/components/ui/Display';
import { useConfirm } from '@/components/ui/Modal';
import { useAction } from '@/components/ui/Toast';
import { useWorkspace, useWsQuery } from '@/context/WorkspaceContext';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { PrinterControlStatus } from '@/lib/types';
import styles from '@/components/settings/Settings.module.css';

interface SetUp {
  code: string;
  expiresAt: string;
  server: string;
}

/** The optional program that lets the app pause a print and switch a printer's light. */
export function PrinterControlSection() {
  const { canEdit, wsPath } = useWorkspace();
  const { data: control, error } = useWsQuery<PrinterControlStatus>('/printer-control');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  // Only ever shown by the request that made it, so it lives here until the page is left, runs out or is used.
  const [setUp, setSetUp] = useState<SetUp | null>(null);
  useEffect(() => {
    if (!setUp) return;
    const timer = window.setTimeout(() => setSetUp(null), new Date(setUp.expiresAt).getTime() - Date.now());
    return () => window.clearTimeout(timer);
  }, [setUp]);
  const online = control?.online ?? false;
  useEffect(() => {
    if (online) setSetUp(null);
  }, [online]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!control) return null;

  const newCode = () => run(async () => setSetUp(await api.post<SetUp>(wsPath('/printer-control/pairing')!)));
  const disconnect = async () => {
    const ok = await confirm({
      title: 'Disconnect printer control?',
      message: 'The pause and light buttons and the sliced files disappear from Wrkbench. The program keeps running, and Claude can still use it if you set that up.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (ok && (await run(() => api.delete(wsPath('/printer-control')!), 'Printer control disconnected'))) setSetUp(null);
  };

  return (
    <>
      <SectionTitle>Printer control</SectionTitle>
      <Muted>
        Optional. With the separate printer control program running in your workshop, operators, admins and owners can pause a print, switch a
        printer's light and add sliced files. Starting, resuming, stopping, heating and changing filament also need a passkey that is trusted on the program&apos;s own page. The printer must be in LAN Only Mode with Developer Mode on, which switches Bambu Handy off.{' '}
        <a href="https://github.com/hussxin5046/filament-tracker/wiki/Printer-control-in-Docker" target="_blank" rel="noreferrer noopener">
          How to set the program up
        </a>
      </Muted>
      <div className={styles.general}>
        <div className={styles.bridgeHead}>
          <div className={styles.memberText}>
            <strong>Printer control program</strong>
            {control.paired && <Muted>{online ? `Version ${control.version || 'unknown'}` : `Last seen ${control.lastSeenAt ? formatDateTime(control.lastSeenAt) : 'never'}`}</Muted>}
          </div>
          <Badge tone={online ? 'ok' : control.paired ? 'warn' : 'neutral'}>{online ? 'Connected' : control.paired ? 'Offline' : 'Not connected'}</Badge>
        </div>

        {setUp && (
          <>
            <Muted>On the program's own web page, under Wrkbench, enter these two. The code works once, until {formatDateTime(setUp.expiresAt)}.</Muted>
            <div className={styles.command}>
              <Muted>Wrkbench address</Muted>
              <code className={styles.commandText}>{setUp.server}</code>
            </div>
            <div className={styles.command}>
              <Muted>Set-up code</Muted>
              <code className={styles.commandText}>{setUp.code}</code>
            </div>
          </>
        )}

        {canEdit ? (
          <div className={styles.danger}>
            <Button icon={KeyRound} onClick={newCode} disabled={busy}>
              {control.paired ? 'New set-up code' : 'Connect printer control'}
            </Button>
            {control.paired && (
              <Button variant="danger" icon={Unplug} onClick={disconnect} disabled={busy}>
                Disconnect
              </Button>
            )}
          </div>
        ) : (
          !control.paired && <Muted>An admin or owner can connect it.</Muted>
        )}
      </div>
    </>
  );
}
