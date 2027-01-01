# Members and roles

A workspace can be shared with the people you work with. Each member has a **role** that decides what they can change.

![Members under Settings](images/members.png)

## The four roles

| Role | Can |
| --- | --- |
| **Owner** | Everything an admin can, plus: invite and remove members, change roles, turn the job request link on or off, change the workspace's name, currency and target margin, or delete it |
| **Admin** | Add, change and delete everything else: items, categories, machines, maintenance tasks, suppliers, locations, printers and their cameras, printer control, location displays. Price projects, move them between stages and delete them. Review job requests. Undo stock changes. Import data |
| **Operator** | The day-to-day work: create, start, finish, cancel and reorder jobs, and add material a finished job used; create projects and put jobs in them; take stock away (never add it); log maintenance; load and unload slots, and say which spool goes into a printer next; pause a print, change a printer's light, speed and fans, move it by hand and add sliced files, and with a [trusted passkey](Printer-control-in-Docker.md#approve-with-a-passkey) start, resume and stop prints, set temperatures and change filament, if [printer control](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional) is connected; move items between locations; find a spool on its location display and take it out; write and tie spool tags; forget a spool read at a display; comment on job requests and move them along; ask the AI assistant questions |
| **Viewer** | Look at everything, change nothing. Viewers see the AI summary but cannot ask it questions |

Whoever creates a workspace is its first owner. A workspace can have more than one owner.

The server checks every change against the member's role, so hiding a button is never the only protection.

## Invite someone

Only owners can do this, and not from a guest session. If Wrkbench asked you to confirm your own email address, do that first.

1. Go to **Settings**, **Members**.
2. Under **Invite someone by email**, enter their email, choose a **Role**, and press **Invite**.
3. They get an email from Wrkbench. Once they sign in with that address, a notice at the top of the page lets them **Accept** or **Decline**. Someone without an account creates one with that address first. If they are asked to confirm their address, the notice appears after they have.

They only become a member when they accept. The workspace then appears in their **Workspace** menu.

Invitations nobody has answered are listed under **Waiting for an answer**, where you can cancel them. They run out after 30 days. To change the role you offered, invite the same address again. You can send 20 invitations an hour.

Wrkbench does not tell you whether an address already has an account. If whoever runs your copy of Wrkbench has not set up email, no message is sent, so tell the person to sign in and look for the notice.

## Change a role or remove someone

Owners can change anyone's role from the list, or remove a member. A removed member loses access straight away; what they did stays in the [Activity](Dashboard-and-reports.md#activity) log.

## Leave a workspace

Under **Settings**, **Workspace**, **Leave or delete**, any member can leave. An owner can also delete the workspace, which removes everything in it for everyone.

If you are a workspace's only owner, make someone else an owner before you leave it or delete your account. See [Your account](Catalogue-and-settings.md#your-account).
