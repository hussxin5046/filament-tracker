# Getting started

This is the one guide to follow when you are new. It goes from signing in to printers that keep your stock up to date, in order, and links to the full page for each step.

**You do not need all of it.** Steps 1 to 4 give you a working workshop. Steps 5 to 7 are for Bambu Lab printers. Steps 8 to 10 are extras: pick the ones you want.

| Step | What you get | What you need |
| --- | --- | --- |
| [1. Sign in](#1-sign-in) | An account, or a guest session to look around | An email address |
| [2. Create a workspace](#2-create-a-workspace) | Your workshop, with categories and machines filled in | |
| [3. Add your stock](#3-add-your-stock) | What you have, where it is, and when to reorder | |
| [4. Run your first job](#4-run-your-first-job) | Stock that goes down by itself when work is done | |
| [5. Connect your printers](#5-connect-your-printers) | Live status, and prints that become jobs | A computer in the workshop that stays on, and each printer's access code |
| [6. Link your spools](#6-link-your-spools) | Filament taken from the right spool | Step 5 |
| [7. Check it with one print](#7-check-it-with-one-print) | Proof that it all works | Step 6 |
| [8. See the camera](#8-see-the-camera-optional) | Pictures from the printer's own camera | Step 5, and a setting on the printer |
| [9. Pause, lights and Claude](#9-pause-lights-and-claude-optional) | **Pause** and light buttons, sliced files added from any device, and prints started by asking Claude | A second program, and two settings on the printer that **switch Bambu Handy off** |
| [10. Labels, tags and displays](#10-labels-tags-and-displays-optional) | Find, fetch and put away by scanning | A label printer, NFC stickers or a small screen |

## 1. Sign in

![The sign-in page](images/sign-in.png)

Press **Create an account**, or **Continue as guest** to look around first with sample data. If you create an account, open the link Wrkbench emails you: you need it before you can invite people.

Guest sessions are deleted after 7 days and cannot connect printers. You can turn one into an account at any time and keep what you set up.

Passwords, passkeys and two-step sign-in are covered in [Signing in and account security](Signing-in.md).

## 2. Create a workspace

A **workspace** is one workshop: its stock, machines, jobs and members. You can belong to several and switch between them with the **Workspace** menu at the top of the sidebar.

![Creating a new workspace from a template](images/new-workspace.png)

Setting up a workspace is a few short steps, with **Next** and **Back** to move between them.

1. **Workspace**: give it a name and a **Currency** (a 3-letter code such as GBP, EUR or USD, used for costs). An owner can also set a **Default filament price** per kilogram under **Settings**, **Workspace**, so jobs have a cost before you price each spool. [Workspace settings](Catalogue-and-settings.md#workspace)
2. **Start from**: pick the template closest to your workshop:

   | Template | Starts you with |
   | --- | --- |
   | Blank | Nothing. You add your own categories, units and machines |
   | 3D printing | Filament by weight, resin, nozzles and spares, printer maintenance schedules |
   | CNC machining | Endmills with tool-life hours, bar and block stock, collet and spindle checks |
   | Laser cutting | Sheet stock with searchable offcuts, optics and extraction filter schedules |
   | Mixed workshop | Printing, CNC, laser and finishing together, with every starter category |
   | School lab | Class kits, safety equipment and shared machines, with a locked store and termly safety checks |
   | Example maker space | A fully filled-in sample with machines, stock and jobs, useful for learning the app |

   Under **Adjust what gets created**, untick anything you do not need.
3. **Your machines** (optional, **Skip for now** if you like): pick the machines you own from the built-in catalogue. Each one arrives with its specs, its feeders or tool changers, and its maintenance schedules.
4. **Make it yours** (your first workspace only): pick light or dark mode, a palette and an accent colour. It is saved to your account as you choose; change it later under [Settings, Appearance](Catalogue-and-settings.md#appearance).
5. Press **Create workspace**.

A template only fills things in for you. Everything stays editable afterwards.

## 3. Add your stock

1. **Make a few places.** On **Locations**, press **Add location** for each room, shelf or drawer you keep things in. See [Locations](Locations.md).
2. **Add what you have.** On **Inventory**, press **Add item** and choose **From the catalogue** to have a real product's details filled in, or **From scratch**. See [Inventory](Inventory.md#add-an-item).
3. **Give each item a price and a minimum.** The price makes job costs and stock value right. The **Minimum stock level** puts the item on the **Reorder** list in time.

Already have a spreadsheet? [Import it](Backups-and-data.md#import-items-from-a-spreadsheet) instead. If you have an AMS, you can leave the spools that are in it until step 6, where they can be added from what the printer reports.

## 4. Run your first job

1. On **Jobs**, press **New job**. Give it a name, a machine and a run time, and add what it uses.
2. Press **Save as planned**, then open the job and press **Start**.
3. When the work is done, press **Finish**. The materials leave your stock, the machine's hours go up and the cost is saved.

See [Jobs and the queue](Jobs-and-queue.md). To let other people help, invite them under **Settings**, **Members**: see [Members and roles](Members-and-roles.md).

## 5. Connect your printers

There are two separate programs for Bambu Lab printers. Most people only need the first.

| | The **bridge** | The **printer control program** |
| --- | --- | --- |
| What it is for | Reading: status, AMS, what each print used, the camera | Acting: pause, light, keeping sliced files, and prints started through Claude |
| Can it control the printer? | No | Yes |
| Change on the printer | None (one setting for the camera on some models) | **LAN Only Mode** and **Developer Mode** both on |
| What you give up | Nothing | Bambu Handy and Bambu's cloud stop working for that printer, and filament is no longer taken from stock by itself |
| Tried on real printers | X2D and H2D | X2D only, and still a draft |

Start with the bridge:

1. In **Settings**, **Printers**, press **Add bridge** and copy the command it shows.
2. Run it on a computer in the workshop that stays on. **On a Windows PC or a Mac with Docker, take `--network host` out of the command first**, or the bridge will not reach your printers.
3. When the badge says **Connected**, press **Add printer** and enter the printer's **Access code** from its screen. On Windows or a Mac, use **Enter address and serial number by hand**.

Each step in full, with what to do when one fails: [Connecting printers](Connecting-printers.md).

## 6. Link your spools

Open **Machines**. Each AMS is drawn with its spools in their slots. A slot that says **Link to stock** holds a spool Wrkbench does not know yet:

1. Tap the slot.
2. Press **Choose from stock** if you have already added the spool. Otherwise press **Pick from catalogue** or **Add as a new spool**.

Bambu Lab's own spools are recognised by themselves from then on. Any other spool needs linking again after you swap it. A loaded spool is counted in the AMS and not on a shelf, and when it comes out it is **On the move** until you put it away. See [AMS and spools](AMS-and-spools.md).

## 7. Check it with one print

Start a small print the way you usually do, then look for these:

1. Within a few seconds the print appears under **Jobs**, in progress, and the printer's card shows its progress.
2. The job lists the filament it will use, with the right spool.
3. When it ends, the job moves to **History** and the spool has gone down by the grams it used.

No materials on the job, or the wrong spool? See [what you need for the grams to be right](Prints-and-filament-use.md#what-you-need-for-the-grams-to-be-right).

## 8. See the camera (optional)

The camera is off until you switch it on, in this order:

1. On an X1, P2S, H2 or X2, switch on **LAN Only Liveview** on the printer's screen. This is not the same as LAN Only Mode.
2. Start the bridge again with its camera option.
3. In **Settings**, **Printers**, press **Switch camera on** beside the printer. Then press **Controls and camera** on its card (**Camera and temperatures** until you connect printer control).

Everyone in the workspace can then see it. The commands, and who sees what, are in [See the camera](Connecting-printers.md#see-the-camera-optional).

To be told when a print stops, fails or may be spaghetti, press **Turn on notifications** in **Settings**, **Your account**, on each phone or computer. On an iPhone, add Wrkbench to the Home Screen first. See [Get alerts on your phone](Connecting-printers.md#get-alerts-on-your-phone-optional).

## 9. Pause, lights and Claude (optional)

Read the table in [step 5](#5-connect-your-printers) first, because of what you give up. Then choose how to run the printer control program:

| You want | Run it | Guide |
| --- | --- | --- |
| Printer buttons in Wrkbench, Claude on any device, or both | In Docker, on a machine that stays on | [Printer control in Docker](Printer-control-in-Docker.md) |
| Claude on one computer only | On that computer | [Controlling printers with Claude](Controlling-printers.md) |

For the buttons, finish with **Connect printer control** under **Settings**, **Printers**: see [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional). The buttons are under **Controls and camera** on the printer's card. Try the light first, then pause a small print while you stand beside the printer. To add a sliced file, open **Machines** and press **Sliced files**: see [Sliced files from Wrkbench](Printer-control-in-Docker.md#sliced-files-from-wrkbench).

To start, resume and stop prints, set temperatures or change filament from Wrkbench, your passkey has to be trusted once on the program's own page: see [Approve with a passkey](Printer-control-in-Docker.md#approve-with-a-passkey).

## 10. Labels, tags and displays (optional)

- **[Labels](Labels-and-scanning.md)**: print a QR label for any item or place, and scan it with a phone or a barcode scanner.
- **[Spool tags](Spool-tags.md)**: put an NFC sticker on a spool, so a tap opens it and Wrkbench knows which spool went into which slot.
- **[Location displays](Location-displays.md)**: a small screen on a shelf that shows what is there and lights up the spool you are looking for.

## Find your way around

The sidebar has one entry per screen. On a phone, four of them sit in a bar at the bottom and the rest are under **More**. You can change the order, hide pages you do not use, and choose which four go in the phone bar, under [Settings, Navigation](Catalogue-and-settings.md#navigation).

| Screen | What it is for | Guide |
| --- | --- | --- |
| **Overview** | What needs attention before the next job | [Dashboard and reports](Dashboard-and-reports.md) |
| **Inventory** | Everything you stock, and how much is left | [Inventory](Inventory.md) |
| **Locations** | Where things are kept, what is in each place, and putting things away | [Locations](Locations.md) |
| **Jobs** | Work to be done, the queue per machine, and requests from outside | [Jobs and the queue](Jobs-and-queue.md), [Job requests](Job-requests.md) |
| **Maintenance** | Recurring servicing, by date or by hours of use | [Maintenance](Maintenance.md) |
| **Machines** | Your equipment and what is loaded in it | [Machines](Machines.md) |
| **Reorder** | What to buy, grouped by supplier | [Inventory](Inventory.md#reordering) |
| **Activity** | Every change, who made it, and undo for stock mistakes | [Dashboard and reports](Dashboard-and-reports.md#activity) |
| **Settings** | Categories, units, suppliers, members, printers, import and export; and your own appearance, menu order and account | [Catalogue and settings](Catalogue-and-settings.md) |

A red number on a sidebar entry counts things waiting there: overdue maintenance, items to reorder, requests to check.

On a phone, anything that opens over the screen (an item, a form, **More**) slides up from the bottom. To close it, drag the bar at its top downwards and let go, flick it down, or press the **X**.

### Search

**Search**, at the top of the sidebar (the magnifying glass at the top of the screen on a phone), finds any page, any section of Settings, any item in your inventory and a few everyday actions such as **Scan a label** or **Sign out**. Type a few letters, move through the results with the up and down arrow keys, and press **Enter** to open the one that is highlighted.

With a keyboard, **Ctrl K** opens it from anywhere (**⌘K** on a Mac), and pressing it again or **Esc** closes it. The shortcut is shown next to **Search** in the sidebar. It works while you are typing in a field, but not while another dialog is open.

### Whole workshop or one machine

The **Whole workshop** button at the top right of most screens lets you pick a single machine. While one is picked, Overview becomes that machine's own page, and Inventory, Jobs, Maintenance and Reorder only show what concerns it. Pick **Whole workshop** again to go back. This is called **machine focus**, and Wrkbench remembers your choice on each device.

## Next steps

- Keep machines serviced: [Maintenance](Maintenance.md).
- Take work from people outside: [Job requests](Job-requests.md).
- See what changes each week: [Patch notes](Patch-notes.md).
- Something not working? [Troubleshooting](Troubleshooting.md). A word you do not know? [Glossary](Glossary.md).
