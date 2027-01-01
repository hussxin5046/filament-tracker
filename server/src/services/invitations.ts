import { prisma } from '@/db';
import { appUrl, confirmationRequired, sendMail } from '@/services/mail';

/** An invitation nobody answered is deleted after this long: the address may belong to someone who never signed up. */
export const INVITATION_DAYS = 30;
const cutoff = () => new Date(Date.now() - INVITATION_DAYS * 24 * 60 * 60 * 1000);

/** Picks out the invitations that can still be answered. */
export const stillOpen = () => ({ createdAt: { gte: cutoff() } });

/**
 * The address a user can answer invitations for, or null. A guest has none, and until an address is confirmed the
 * account may belong to someone who only typed it in.
 */
export async function invitableEmail(userId: string): Promise<string | null> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, isGuest: true, emailVerifiedAt: true } });
  return user.isGuest || (confirmationRequired() && !user.emailVerifiedAt) ? null : user.email;
}

/**
 * The same words whether or not the address has an account. Only the inviter's confirmed address is quoted, never a
 * name they typed, so an invitation cannot be used to send someone a message.
 */
export function sendInvitation(to: string, inviterEmail: string): void {
  sendMail({
    to,
    subject: 'You are invited to a workspace on Wrkbench',
    text: [
      'Hello,',
      '',
      `${inviterEmail} invited you to join their workspace on Wrkbench.`,
      '',
      `To accept or decline, sign in with this email address, or create an account with it: ${appUrl('/')}`,
      '',
      `The invitation lasts ${INVITATION_DAYS} days. If you do not know them, ignore this email and nothing happens.`,
    ].join('\n'),
  });
}

export async function forgetOldInvitations(): Promise<void> {
  await prisma.invitation.deleteMany({ where: { createdAt: { lt: cutoff() } } });
}
