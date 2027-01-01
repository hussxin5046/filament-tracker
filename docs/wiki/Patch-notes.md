# Patch notes

What changed in Wrkbench, week by week, newest first. Weeks run from Monday to Sunday. A week with nothing you would notice has no entry.

The hosted Wrkbench always has the latest changes. If you run your own copy, look for **Running your own copy** before you update.

## 28 December 2026 to 3 January 2027

**New**

- **See a printer's camera in Wrkbench.** It is off until you switch it on, on the bridge and for each printer. [See the camera](Connecting-printers.md#see-the-camera-optional)
- **Change the print speed and the fans, and move the printer by hand**, from the same window. Update the printer control program first. Only tried with pretend printers so far. [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional)
- **Start, resume and stop prints, set temperatures, and load or unload filament from Wrkbench**, each approved with your passkey. Update the printer control program first. Only tried with pretend printers so far. [Approve with a passkey](Printer-control-in-Docker.md#approve-with-a-passkey)
- **Pause a print and switch the light** from **Machines**, with the separate printer control program connected. [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional)
- **Add sliced files from any device**, and see the picture, time and filament of each, with printer control connected. [Sliced files from Wrkbench](Printer-control-in-Docker.md#sliced-files-from-wrkbench)
- **Ask Claude to start, pause and stop prints** (draft). You approve every start yourself. It runs on [one computer](Controlling-printers.md), or [in Docker](Printer-control-in-Docker.md) for use from any device.
- **Print a job from the job itself**: choose its sliced file, press **Print**, and **Print again** for another. Only tried with pretend printers so far. [Print a job](Jobs-and-queue.md#print-a-job)
- **Prints you start from Wrkbench, or through Claude, are taken from stock by themselves**, even in LAN Only Mode. Update the printer control program first. Only tried with pretend printers so far. [Good to know](Prints-and-filament-use.md#good-to-know)
- **Dry filament in an AMS 2 Pro or AMS HT from Wrkbench, or by asking Claude.** It suggests a temperature and time for what is inside, and you can stop it at any moment. Update the printer control program first. Only tried with pretend printers so far. [Dry filament in an AMS](Printer-control-in-Docker.md#dry-filament-in-an-ams)
- **Get a notification on your phone** when a print pauses by itself, fails or may be spaghetti, and when it finishes if you like. Press it to see that printer. Switch it on in **Settings**, **Your account**. Only tried with pretend printers so far. [Get alerts on your phone](Connecting-printers.md#get-alerts-on-your-phone-optional)
- **Set how closely a printer looks for spaghetti** from its controls, or by asking Claude, on printers that can. Update the printer control program first. Only tried with pretend printers so far. [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional)
- **Each AMS is drawn with its spools in their slots**, on **Machines** and **Locations**. [Reading the picture](AMS-and-spools.md#reading-the-picture)
- **Job costs without pricing every spool.** Set a **Default filament price** in **Settings**, and new spools take the last price you paid for that brand and material. **Update costs** in **History** fills in jobs that had no price. [What a job costs](Jobs-and-queue.md#finish-a-job)
- **A status light for the workshop.** A reader with no screen can light a stick of eight: it shows the printer beside it, and yellow when something is low on stock or overdue for maintenance. The tag reader is now optional. Needs display firmware 0.6.0. Not tried on a real light yet. [The status light and the workshop](Location-displays.md#the-status-light-and-the-workshop)
- **People are invited to a workspace** and choose whether to join, instead of being added without being asked. [Invite someone](Members-and-roles.md#invite-someone)

**Changed**

- **The phone layout holds together with large text**, and on touch screens you swipe sideways instead of pressing arrows. Anything with more to show fades at the edge. [Inventory](Inventory.md)
- **Error messages stay until you close them**, so there is time to read them. In handheld mode, a failed scan still clears itself after a few seconds.
- **A spool is in one place at a time.** Loading it takes it off its shelf, and when it comes out it is **On the move** until you put it away. [Taking a spool out](AMS-and-spools.md#taking-a-spool-out)
- **Adding a spool is one short page**: material, colour, brand and how much is left. Everything else can wait. [Add a spool](Inventory.md#add-a-spool)
- **How much is left?** is asked the same way everywhere, and can take the empty spool off what your scale shows. [How much is left](Inventory.md#how-much-is-left)
- **Wrkbench asks before moving a tag** from one spool to another.
- **Currency is fixed once a workspace holds prices or costs.** [Workspace settings](Catalogue-and-settings.md#workspace)
- **Getting started is now one guide**, from signing in to connected printers. Passwords, passkeys and two-step sign-in have [their own page](Signing-in.md).
- **A printer's controls, camera and temperatures open in a window** from its card, so **Machines** shows only the print, the time left and what is loaded. [What the card shows](Connecting-printers.md#step-5-see-it-working)

**Fixed**

- A spool you link while a print is running is now charged for it, and filament that could not be charged is listed on the job.
- Jobs say **No price set** or **No running cost set** instead of showing a cost of zero.
- Saving an item no longer puts back stock that was used while you had it open.
- Changing an item's unit converts its amounts, and stock changes made before a change of unit can no longer be undone by mistake.
- Numbers such as 1,000 are read as a thousand. In imports, a date that could be read two ways is refused.
- On location displays, a print you cancel no longer shows red, and a warning about spaghetti always does.
- Logging a service with more parts than you have now says that stock ran short.

- A printer that leaves its model out of its reports can now be moved and printed to from Wrkbench. [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional)
- **Pause** no longer stops working after the printer's connection drops, and it can be pressed while the light is switching.
- "Not known, look at the printer" stays on the card when the connection goes.
- A printer's access code is no longer kept when its address changes without a new code.

**Running your own copy**

- [Update the bridge](Bridge-reference.md#everyday-tasks) to 0.4.1 and [printer control](Printer-control-in-Docker.md#look-after-it) to 0.7.0 for these fixes, sliced files and all the printer controls.
- `JWT_SECRET` must be at least 32 characters and not the example value, or the server does not start. [Settings](Self-hosting.md#required)
- Node.js 22.12 or newer is needed.
- The camera needs bridge version 0.4.0. [Update the bridge](Bridge-reference.md#everyday-tasks)

## 21 to 27 December 2026

- **Fixed:** printer codes that the maker has never explained are no longer shown as errors, unless the printer marks them as fatal.

## 30 November to 6 December 2026

- **New: a tag reader with no screen**, for tapping spools beside a printer or at a shelf. Beside a printer, a tap marks the spool as the next one going in. [A tag reader with no screen](Location-displays.md#a-tag-reader-with-no-screen)
- **Display firmware 0.5.1.**

## 23 to 29 November 2026

**New**

- **Handheld mode** for mobile computers with a scanner built in, such as a Zebra TC56, and a **Scanner test** for when scans do nothing. [Handheld mode](Labels-and-scanning.md#handheld-mode)
- **Where is it?** lights a spool up on its location display. [Finding a spool](Location-displays.md#finding-a-spool)
- **Location displays can write spool stickers.** [Writing a sticker](Location-displays.md#writing-a-sticker)
- **Add material used** records what a finished job used, such as the sheet a laser job cut. [Add material to a finished job](Jobs-and-queue.md#add-material-to-a-finished-job)
- **Check for new firmware** looks for a display update straight away.

**Changed**

- Spools loaded in an AMS count as put away.
- New accounts confirm that they are old enough to use Wrkbench.
- Boards have scroll buttons, and column headings stay in view.
- If Wrkbench cannot start, it says why instead of showing a blank page.
- **Display firmware 0.4.0 and 0.5.0.**

## 16 to 22 November 2026

**New**

- **QR labels, a Locations page, scanning inside Wrkbench and spool tags.** [Labels and scanning](Labels-and-scanning.md), [Locations](Locations.md), [Spool tags](Spool-tags.md)
- **Location displays**: a small screen that shows what is on a shelf, set up from the browser and updated from **Settings**. [Location displays](Location-displays.md)
- **Projects** group jobs, with cost, profit and a recommended price. [Projects](Jobs-and-queue.md#projects)
- **Barcode scanners work on every screen.** [Use a barcode scanner](Labels-and-scanning.md#use-a-barcode-scanner)
- **Ask your workshop** and a short daily summary, where the server has AI switched on. [Ask your workshop](Dashboard-and-reports.md#ask-your-workshop-ai)
- **Passkeys and two-step sign-in.** [Signing in and account security](Signing-in.md)
- **Search**, **Undo** after a change, and panels you can swipe away on a phone.
- Laser jobs on an H2D are followed as jobs, and a running print shows the slicer's picture of its plate.
- Choose what goes in an export, switch off the daily report, and reorder or hide pages in the menu.

**Changed**

- New passwords need at least 12 characters, and new accounts confirm their email.
- Categories, units, machine types and suppliers share one **Lists** section in **Settings**.

**Running your own copy**

- Nightly backups to your own storage. [Backups](Self-hosting.md#backups)
- Limits on how much room uploaded files can take. [Uploads](Self-hosting.md#uploads-from-job-requests)

## 9 to 15 November 2026

The first week.

- Stock, machines, maintenance, jobs and job requests, with a guest session to try it all.
- Roles, the activity log and a print queue.
- The built-in catalogue of machines and materials.
- Bambu Lab printers through the bridge, with prints that become jobs and take their filament from stock.
- Your own colours and light or dark mode.
- Wrkbench becomes open source under the AGPL-3.0, and this wiki is published.
