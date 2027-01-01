# Connecting printers

Wrkbench can read Bambu Lab printers: every AMS and what is in each slot, how much filament is left on tagged spools, humidity and drying, nozzle, print progress and error codes.

The bridge only reads. It cannot start, stop or change a print, and the printer stays set up exactly as it is now: cloud mode, Bambu Studio and Bambu Handy all keep working. You do not need LAN-only mode or Developer Mode.

New to the words used here (bridge, AMS, access code)? See the [Glossary](Glossary.md).

## How it works, in one paragraph

A printer can only be reached from its own network, and Wrkbench runs somewhere else. So a small program, the **bridge**, runs on a computer in your workshop. It talks to the printers on one side and makes a single outgoing connection to Wrkbench on the other. You do not open any ports on your router.

```
printer  <-- your network -->  bridge  -- outgoing connection -->  Wrkbench  -->  your browser
```

## Before you start

You need:

- **An admin or owner account** in the workspace. (Guest sessions cannot add a bridge.)
- **A computer for the bridge** that is always on and on the same network as the printers: a Raspberry Pi, a mini PC, a NAS, or a desktop that stays on. It needs either Docker, or Node.js 22.12 or newer.
- **Each printer's access code.** On the printer's screen: **Settings**, then **Network** (on some models **Settings**, **General**, **LAN Only Mode**). It is 8 characters. You do not have to switch LAN Only Mode on; you only need to read the code.
- If printers are not found automatically, each printer's **address** (same Network screen, for example `192.168.1.50`) and **serial number** (**Settings**, then **Device**).

One bridge serves up to 20 printers. A workspace can have up to 3 bridges, for printers on separate networks.

## Step 1: add a bridge in Wrkbench

1. Open **Settings**, then **Printers**.
2. Press **Add bridge**.
3. Give it a name that says where it runs, such as "Workshop Pi", and press **Add and show set-up command**.

The bridge now appears as **Not set up**, with a command to copy. The command contains a one-time code that works **once, for 10 minutes**. If it runs out, press **New set-up code**.

## Step 2: run the command on the bridge computer

Pick whichever fits the computer. Docker on a Mac or Windows PC cannot find printers by itself: leave out `--network host` and add them by address (step 4, "by hand"), or use the second option.

**With Docker (recommended).** Paste the first command into a terminal on the bridge computer. Always copy the one Wrkbench shows, which has your own address, code and image, all on one line. On a Mac or Windows PC, delete `--network host` from it before you press Enter. It looks like this, split over three lines here to fit:

```
docker run -d --name wrkbench-bridge --restart unless-stopped --network host \
  -v wrkbench-bridge:/data ghcr.io/hussxin5046/wrkbench-bridge:latest \
  --server https://your-wrkbench-address --pair ABCD-EFGH-JKMN
```

- `--restart unless-stopped` starts it again after a reboot.
- `--network host` lets it hear printers announce themselves. Without it, add printers by address (step 4, "by hand").
- `-v wrkbench-bridge:/data` keeps its settings through updates. Do not leave it out.

If the image has not been published yet, build it once from a copy of the repository: `docker build -f bridge/Dockerfile -t wrkbench-bridge .` and use `wrkbench-bridge` as the image name in the command.

**Without Docker.** On a computer with Node.js 22.12 or newer and a copy of the repository:

```
npm install
npm run bridge -- --server https://your-wrkbench-address --pair ABCD-EFGH-JKMN
```

Leave it running. To have it start by itself, run it under whatever you use for services (systemd, pm2, Task Scheduler). After the first run it needs no options: `npm run bridge`.

Either way, the bridge prints `Paired with "<your workspace>"` and then `Connected to ...`.

## Step 3: check the bridge is connected

Back in **Settings**, **Printers**, the bridge's badge changes to **Connected** by itself within a few seconds, and **Add printer** becomes available.

![Settings, Printers with a connected bridge and three printers](images/settings-printers.png)

If it stays **Not set up**, see [When something is wrong](Bridge-reference.md#when-something-is-wrong).

## Step 4: add a printer

1. Press **Add printer** on the bridge.
2. Wait a moment for the list. Printers announce themselves every few seconds; press **Look again** if yours is not there yet.
3. Pick your printer from the list.
   - Not listed? Press **Enter address and serial number by hand** and type both.
4. Type the printer's **Access code**.
5. Under **Machine in Wrkbench**, choose the machine this printer already is in your workspace, or leave **Add as a new machine** and give it a name. If a machine already carries the same serial number it is chosen for you.
6. Press **Connect**.

![Adding a printer: pick it, enter its access code, choose the machine](images/add-printer.png)

Wrkbench has the bridge try the code against the printer before saving anything. It takes a few seconds. If the code or address is wrong you are told straight away and nothing is saved.

Repeat for each printer.

## Step 5: see it working

Open **Machines**. The printer's card now shows:

- a grey panel with what it is doing: state, the print's name and progress, time left, and any error codes (each links to the maker's explanation). Some printers report numbers the maker has never explained, even when nothing is wrong. Wrkbench leaves those out unless the printer marks them as fatal;
- a button that opens the rest: temperatures, and each nozzle's size and type (on a two-nozzle printer, the one printing now is marked **In use**). The button is called **Temperatures**, **Camera and temperatures**, **Controls** or **Controls and camera**, depending on what you have set up;
- its AMS units as attached hardware, marked "read from the printer", with humidity and temperature;
- each slot showing what the printer sees in that tray.

![A connected printer's card: live status, then each AMS and its slots](images/machine-card.png)

Slots that say **Link to stock** hold a spool Wrkbench cannot yet tie to an item. Linking them is one tap each: see [AMS and spools](AMS-and-spools.md).

## See the camera (optional)

Wrkbench can show what a printer's own camera sees, with a new picture about every two seconds. It is **off until you switch it on in two places**, because a camera can also see people and the room.

> **This is new.** It has shown pictures from a real X2D. Other models have not been tried yet, and their steps below come from community descriptions.

1. **On the printer.** On an X1, P2S, H2 or X2, switch on **LAN Only Liveview** on its screen. Community guides say this does not need LAN Only Mode, so Bambu Handy should keep working. On an A1, check that video is switched on in the camera settings. A P1P may have no camera fitted.
2. **On the bridge computer.** This needs bridge version 0.4.0 or newer. Start the bridge with its camera option. With Docker, first get the newest image, then remove the container and start it again. Your settings are kept in the volume. On a Mac or Windows PC leave out `--network host`, or the bridge may not reach the printers:

   ```
   docker pull ghcr.io/hussxin5046/wrkbench-bridge:latest
   docker rm -f wrkbench-bridge
   docker run -d --name wrkbench-bridge --restart unless-stopped --network host -v wrkbench-bridge:/data ghcr.io/hussxin5046/wrkbench-bridge:latest --camera
   ```

   Without Docker: `npm run bridge -- --camera`. For an X1, P2S, H2 or X2 that computer also needs **ffmpeg** installed; the Docker image includes it.
3. **In Wrkbench.** Open **Settings**, **Printers** and press **Switch camera on** beside the printer.

Then open **Machines** and press **Controls and camera** on the printer's card. If you cannot use the controls, the button says **Camera and temperatures**.

- **Who can see it:** everyone in the workspace, viewers included, while it is switched on. Guest sessions and people outside the workspace cannot.
- **When pictures are sent:** only while someone has that window open. Close it, and the bridge lets go of the camera a few seconds later.
- **Nothing is stored.** Pictures pass through Wrkbench on the way to you and are not kept.
- **Data:** roughly 180 MB an hour for a printer being watched, if its pictures are about 100 kB each. People watching the same printer share one feed from your workshop.
- **At most four cameras at a time** are read by one bridge.

To stop, press **Switch camera off**. To be sure no picture can leave your network, start the bridge without its camera option.

## Get alerts on your phone (optional)

Wrkbench can send a notification when a printer needs you, even while it is closed. Each phone or computer is switched on by itself, and makes its own choices.

1. **On an iPhone or iPad only:** open Wrkbench in Safari, press **Share**, then **Add to Home Screen**, and open it from there. Apple allows notifications only that way.
2. In **Settings**, **Your account**, find **Notifications on this device** and press **Turn on notifications**. Allow them when your device asks. A notification says that they are on.
3. Tick what you want to hear about:

| Choice | When it is sent |
| --- | --- |
| **Possible spaghetti** | The printer itself says it has seen a failed print |
| **A print paused by itself** | For example when a spool runs out. Not when someone pressed pause |
| **A fault or a failed print** | The printer shows a serious fault during a print, or the print fails. Not when someone cancelled it |
| **A print has finished** | Off until you tick it |

Press a notification to open that printer's controls, with its camera if that is switched on. **Pause** and **Stop** are beside it with [printer control](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional) connected.

- **Wrkbench never pauses a print by itself.** Some printers do when they see spaghetti, and the notification says which it was.
- **Not every printer looks for spaghetti.** The X1, H2 and X2 series can. Wrkbench does not study the pictures itself, so a P1 is covered for pauses, faults and finished prints only.
- **You hear about every workspace you are in.** Signing out on a device stops its notifications, and signing out everywhere stops them all.
- **They need the bridge running.** If it is off, nothing is sent, so an alert is a help and not a safety device.

So far this has only been tried with pretend printers.

## Pause a print, switch the light or add sliced files (optional)

The bridge only reads. To control a printer from Wrkbench, and have a place for sliced files you can print, connect the separate printer control program. See [Pause and light from Wrkbench](Printer-control-in-Docker.md#pause-and-light-from-wrkbench-optional).

## What is stored where

- **The access code** passes through Wrkbench once, on its way to the bridge. It is kept only in the bridge's own settings file on the bridge computer. Wrkbench never stores it.
- **Wrkbench stores** the printer's serial number, model, firmware version, address on your network, and its last reported status.
- **The bridge** only connects to printers on a private network, and cannot send a printer anything except "send me your status". Its camera option adds pictures from the printer's camera, and no way to control anything. It also downloads a print's sliced file from the address the printer gives, to read what the print uses. It remembers each printer's certificate and will not hand the access code to a different device that turns up at the same address.

## Changing things later

| To do this | Do this |
| --- | --- |
| The printer has a new access code or address | **Settings**, **Printers**, **Access code** on that printer |
| Stop reading a printer | **Disconnect**. The machine, its AMS units and what is loaded all stay; they just stop updating |
| Move the bridge to another computer | **New set-up code**, run the command on the new computer, then re-enter each printer's access code |
| Remove a bridge | **Remove**. Its printers are disconnected; nothing else is deleted |

## Good to know

- This reads the printer the same way community tools do, not through an official Bambu Lab interface. A printer firmware update can change or break it.
- The reading was written from public notes on how the printers report, and has since been checked against recordings from a real X2D (with an AMS 2 Pro, an AMS HT and two outside spool holders) and a real H2D with a 40 W laser. Other models, and automatic discovery, are not yet confirmed on real hardware. If something on screen does not match the printer, the [record command](Bridge-reference.md#recording-what-a-printer-reports) captures what is needed to fix it.
- Prints are followed as jobs and the filament they use is taken from stock: see [Prints and filament use](Prints-and-filament-use.md). Wrkbench and the bridge only read printers. A separate program can control printers, from Wrkbench or through Claude: see [step 9 of Getting started](Getting-started.md#9-pause-lights-and-claude-optional) for what it needs and what you give up.
