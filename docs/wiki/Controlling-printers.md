# Controlling printers with Claude (draft)

A separate program, the **printer control program**, lets Claude on your computer send prints to a Bambu Lab printer and pause, resume or cancel them. It can also look up your stock and queue in Wrkbench, so you can ask things like "which slot has enough black PLA for this?"

> **This is an early version, tried on one printer so far.** On an X2D, these have worked: reading its status, the light, starting one small print, pausing and resuming. Cancelling, heating, drying and turning heaters off have not been tried on a real printer, and nothing has been tried on an H2D. Stay beside the printer the first few times, and be ready to use the stop button on its screen.

The [bridge](Bridge-reference.md) is not part of this. It still only reads your printers, and nothing changes for you unless you set this program up.

This page is about running it on your own computer. **To use it from your phone or any other device,** with your computer off, see [Printer control in Docker](Printer-control-in-Docker.md).

## What it can do

| Ask Claude to | What happens |
| --- | --- |
| Show what a printer is doing, or what a sliced file needs | Straight away |
| Preview a sliced file: its layers, AMS slots and settings | Straight away. A page opens in your browser and nothing starts |
| Look up stock, loaded spools or the queue in Wrkbench | Straight away. It can never change them |
| Pause a print, stop drying in an AMS, turn heaters off when nothing is printing, change the light or the print speed, set spaghetti detection to low, medium or high | Straight away |
| Copy a sliced file to the printer | Straight away. Nothing starts |
| **Start or resume a print, cancel one, heat the nozzle or bed, or dry filament in an AMS** | **You are shown a form, in Claude or in your browser, and must tick the box first** |

None of the tools this program gives Claude can fill in that form. It is not a lock on the printer, though: see [What the form does not protect against](#what-the-form-does-not-protect-against). An answer counts once, for ten minutes, and only if the printer and the file are still as they were when you were asked. The printer is checked once more after the file is copied. If anything you approved has changed, such as a spool, nothing starts.

**If the app you are using cannot show the form,** the same question opens as a page in your browser, on the computer that runs this program. Read it, tick the box and press **Approve**, or press **Do not do it**. If Claude has stopped waiting by then, tell it that you have answered. Nothing is sent until you approve, and the page stops working after ten minutes. Claude is not given the page's address.

**Turning the nozzle off** turns off both nozzles on a printer with two. Claude then tells you what the printer reports for each one. If one is not reported as off, treat it as hot and use the printer's screen. A nozzle or bed that was hot takes a while to cool.

If the printer is showing an error, the form gives its code. Look at the printer's screen before you tick the box.

It cannot see whether the plate is empty, so look before you tick the box.

**To call off a start you have approved,** cancel it in Claude, or ask Claude to stop or pause, while the file is still being copied. Nothing is started, and you are not asked to confirm. Once the copy is finished the start has been sent: use the stop button on the printer's screen, or ask Claude to cancel the print.

**Starting a print works on the H2D and X2D only for now,** and only the X2D has been tried so far, with one small print. Stay beside the printer, and use a small print first. On any other model, including the H2D Pro, nothing is copied or started. The other things in the table are not limited to those two.

## Checking a print before it starts

Each time you ask to start a print, a preview page opens in your browser before the form appears. You can also ask for the page on its own, for example "preview the bracket with the black PLA from slot 3". Nothing can be started from the page.

It shows:

- **Layers.** Every layer, read from the instructions the printer will follow. Drag the slider or press **Play**, and zoom in to look closely. **Colours** switches between what is loaded, what the file asks for, and the type of line (walls, infill, supports and so on).
- **Filament and AMS.** For each filament, what the file asks for beside what the chosen slot holds, how much is needed and roughly how much is left.
- **Settings in the file.** Build plate, layer height, infill, walls, supports and temperatures, where the file lists them.
- **Slicer's picture** of the plate, if the file has one.

**You do not have to say which slot to use.** Each filament in the file is matched to a loaded spool of the same material and a similar colour, whichever slot it is in. The order of filaments in your slicer does not matter, so there is no need to slice again when a spool is in another slot. On a printer with two nozzles, the spool must be on the side the file was sliced for. The form says **matched for you** beside each slot chosen this way, so check it there. You can still name a slot yourself.

Some things stop the print, and you are told why:

- the printer is busy, or has a laser or cutting tool fitted;
- the printer is not an **H2D** or **X2D**. Other models are reported to need a different start message, so each is added only after it has been tried on a real one;
- the file was sliced for another printer model, or for a different nozzle size than the one fitted on that side;
- a slot is empty or holds a different material, or nothing loaded matches a filament and you did not name a slot;
- the plate, or a part or height range on it, uses an infill you never want. This is **grid** to start with; change the `neverInfill` list in the settings file.

Others are shown as **Check these first**, and you decide:

- the loaded colour looks different from the one in the file;
- the spool looks too short for the print. This only works for spools the AMS can measure, and it is an estimate;
- a filament looks sliced for the other nozzle, or a nozzle size is missing and could not be checked;
- the layers could not be drawn;
- the infill could not be fully checked, because the file leaves out the settings of single parts, or does not show which plate they belong to.

The page shows what is in the file. It cannot tell you whether a part will stick, warp or need supports. If you gave single parts their own infill and the page says it could not be fully checked, look at the layers closely.

Pages are kept for about a week in a `previews` folder beside the settings file.

It does not slice models, use a spool holder outside an AMS, load or unload filament, run or resume laser or cutting jobs, or send its own G-code.

## What you give up

Bambu Lab printers only take commands like these with **LAN Only Mode** and **Developer Mode** both on. While they are on:

- **Bambu Handy and Bambu's cloud stop working** for that printer.
- **Anything on your network that has the access code can control the printer**, not only this program. Use a network you trust.
- **The first connection to each printer is taken on trust.** The program remembers the printer's certificate then, and refuses any other device afterwards. It cannot tell whether the very first device to answer is really your printer, and that device is given the access code. Do the first check at home, on a network with nobody on it you do not know.
- **Filament is not taken from stock by itself.** The bridge still follows prints as jobs, but in LAN mode it cannot read what they use, so press **Add material used** on each finished job. Prints started through [printer control in Docker](Printer-control-in-Docker.md) are the exception, once it is connected to Wrkbench: it tells Wrkbench what they use. See [Prints and filament use](Prints-and-filament-use.md#good-to-know).

You can turn both off again to go back.

## What the form does not protect against

The form covers what Claude does through this program. It does not cover everything else Claude, or any other program, can do on your computer. If Claude can run commands as you, as it can in Claude Code, those commands could in principle:

- read the settings file, which holds the printer's access code, and talk to the printer directly;
- start the printer control program themselves and answer the form;
- find the approval page and answer it, if Claude can control your browser or your screen.

To lower that risk:

- **Read each command before you allow it.** Do not skip permission prompts, or use a mode that approves commands for you, in the sessions where you control printers.
- **Use Claude Code's own rules to deny access** to the settings folder and to the printer control program's folder. This stops Claude opening the files itself. It does not stop a script that Claude writes and runs, so treat it as a help and not a wall. See [Claude Code permissions](https://code.claude.com/docs/en/permissions).
- **For a real separation, let Claude do its other work somewhere else:** under another account on the computer, or in a [container or virtual machine](https://code.claude.com/docs/en/sandbox-environments) that cannot open the settings file or reach the printer. Claude Code's command sandbox helps against mistakes, but its makers say it is not a security boundary.
- **Turn Developer Mode off** on the printer when you are not using this.

On a Mac or Linux, the program keeps the settings file closed to other accounts on the computer, and closes it again if it finds it open. On Windows, keep the file inside your own user folder.

## Before you start

You need:

- a computer on the same network as the printer, with Node.js 22.12 or newer and a copy of the repository;
- Claude Code in a terminal, or a chat in the **Claude desktop app**, on that computer. When we tried a chat in the desktop app it could not show the form, so you approve in your browser instead;
- the printer's address, serial number and access code (see [Connecting printers](Connecting-printers.md#before-you-start));
- files already sliced in Bambu Studio and saved with **Export plate sliced file**.

## Set it up

1. In the copy of the repository, run:

   ```
   npm install
   npm run build -w printer-mcp
   node printer-mcp/dist/cli.cjs init
   ```

2. Open the settings file it names and fill in the printer, and the folder you keep sliced files in. Only files in that folder can be sent. Treat this file like a password.
3. On the printer, turn on **LAN Only Mode** and then **Developer Mode**.
4. Check it can read the printer. This sends no commands:

   ```
   node printer-mcp/dist/cli.cjs check
   ```

5. Add it to Claude Code, with the full path to your copy:

   ```
   claude mcp add wrkbench-printers -- node /full/path/to/printer-mcp/dist/cli.cjs
   ```

6. For the first try, ask Claude to turn the printer's light off and on. Then try pausing a small print before you let it start one.

### Adding Wrkbench

To let it read your stock and queue, give it its own Wrkbench account that can only look:

1. Signed in as an owner, go to **Settings**, **Members**. Under **Invite someone by email**, enter an address you can read that has no Wrkbench account yet, choose **Viewer**, and press **Invite**. See [Invite someone](Members-and-roles.md#invite-someone).
2. Sign out, and create an account with that address. If Wrkbench asks you to confirm the address, open the link it emails you.
3. Press **Accept** on the notice at the top of the page. Do not make a workspace with this account.
4. Put the account in the settings file:

```
"wrkbench": { "server": "https://your-wrkbench-address", "email": "...", "password": "..." }
```

It refuses to use an account that can change anything, belongs to more than one workspace, or has two-step sign-in.

## Trying it without a printer

This uses pretend printers and takes sliced files from the folder you name:

```
claude mcp add wrkbench-pretend -- node /full/path/to/printer-mcp/dist/cli.cjs --simulate /full/path/to/folder
```

## When something is wrong

| What you see | Likely cause and what to do |
| --- | --- |
| "A page asking the person to approve this is open" | Look for the page in the browser on the computer that runs this program, answer it, then tell Claude. If you closed it, ask Claude again and it opens once more |
| "it is not known whether it worked" | The printer did not answer. Look at it before trying again. If it never answers, check **LAN Only Mode** and **Developer Mode** are both on |
| "Could not reach" the printer | It is off, its address changed, or it is on another network |
| "A different device answers at this address than before" | The address now belongs to something else, or the printer was reset. If you are sure it is your printer, delete `certificates.json` beside the settings file |
| "That file has not been sliced" | Slice it in Bambu Studio and use **Export plate sliced file** |
