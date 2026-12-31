import { useNavigate } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useAction } from '@/components/ui/Toast';
import { useAuth } from '@/context/AuthContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/store';
import type { InvitationToMe } from '@/lib/types';
import styles from '@/components/layout/ConfirmEmailNotice.module.css';

/** Invitations to other people's workspaces, to accept or decline. Nobody is made a member without saying yes. */
export function InvitationsNotice() {
  const { reload, select } = useWorkspace();
  const { user } = useAuth();
  // Asked for once the address is confirmed, which can happen while this page is open.
  const { data: invitations } = useQuery<InvitationToMe[]>(user?.emailVerified && !user.isGuest ? '/invitations' : null);
  const { run, busy } = useAction();
  const navigate = useNavigate();

  const accept = async (invitation: InvitationToMe) => {
    const joined = await run(async () => {
      const { workspaceId } = await api.post<{ workspaceId: string }>(`/invitations/${invitation.id}/accept`);
      await reload();
      select(workspaceId);
    }, `You joined ${invitation.workspace}`);
    if (joined) navigate('/');
  };

  return invitations?.map((invitation) => (
    <div key={invitation.id} className={styles.notice} role="status">
      <UserPlus size={18} aria-hidden className={styles.icon} />
      <p className={styles.text}>
        <strong>
          {invitation.invitedBy ?? 'An owner'} invited you to {invitation.workspace}
        </strong>{' '}
        as {invitation.role}. Members of a workspace can see your name and email address.
      </p>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => accept(invitation)}>
        Accept
      </Button>
      <Button size="sm" disabled={busy} onClick={() => run(() => api.post(`/invitations/${invitation.id}/decline`), 'Invitation declined')}>
        Decline
      </Button>
    </div>
  ));
}
