# Printer control in Docker (draft)

Run the [printer control program](Controlling-printers.md) in Docker and Claude can use your printers from any device: the phone app, the website or the desktop app. Your own computer can be off. Only the machine running Docker has to stay on, on the same network as the printers.

> **This is an early version.** The controls it sends are the same ones that have been tried on an X2D from a computer. Through the Docker version, Claude has read a real X2D's status and had a light command accepted. Approving a start from the chat or from the link has not been tried on a real printer yet. Stay beside the printer the first few times.

Everything in [Controlling printers with Claude](Controlling-printers.md) still applies: what it can do, what stops a print, and that the printer needs **LAN Only Mode** and **Developer Mode** on.

## How it works

- **Claude reaches it at a secure web address.** A tunnel gives it one without opening anything on your router. Anyone can find that address, so nothing works there without your password.
- **Claude asks you in the chat.** Starting, resuming, cancelling and heating show a form with a box to tick. If the app does not show the form, Claude gives you a link to the same question. Sign in there with your password and answer it. Nothing is sent until you do.
- **Sliced files are added on a web page.** Open your address in any browser, sign in and press **Add file**. Or add them [from Wrkbench](#sliced-files-from-wrkbench). Claude cannot send a file there itself. You can also save files straight into the `files` folder inside `data`.
- **Previews come to you.** Claude shows the slicer's picture in the chat, with a link to every layer.
- **Big files take a few minutes to copy to the printer.** Claude then tells you that the start is approved but has not happened yet. Ask it a little later. Until the copy is done, asking Claude to stop or pause calls the start off.

It is separate from the [bridge](Bridge-reference.md), which still only reads your printers. Both can run on the same machine.

## Before you start

- **A machine with Docker** that stays on: a Windows PC or Mac with Docker Desktop, a mini PC, or a Raspberry Pi with a 64-bit system. It has not been tried on a Pi yet.
- **Git**, and a copy of the repository on that machine.
- **A way in from outside.** Choose one:
  - **Tailscale Funnel.** You need a Tailscale account but no domain. Tailscale still calls Funnel a beta.
  - **Cloudflare Tunnel.** You need a domain that Cloudflare manages.
- Each printer's address, serial number and access code.

## Set it up

### 1. Get the files ready

In your copy of the repository, go to the folder with the Docker files and make your own settings file. On Windows:

```
cd printer-mcp\docker
copy .env.example .env
mkdir data
```

On a Mac, Linux or a Pi:

```
cd printer-mcp/docker
cp .env.example .env
mkdir data
```

On Linux or a Pi, also let the program write there: `sudo chown 1000 data`.

Open `.env` and choose a **password** of at least 14 characters that you use nowhere else. Keep it between the single quotes.

### 2. Set up the address

**With Tailscale Funnel,** in the Tailscale admin console:

1. On the **DNS** page, turn on **MagicDNS** and **HTTPS Certificates**. Note your network's name there, which ends in `.ts.net`.
2. On the **Access controls** page, open the **Funnel** section and choose **Add Funnel to policy**.
3. In **Settings**, **Keys**, make an auth key and put it in `.env` as `TS_AUTHKEY`.
4. In `.env`, set the address to `https://wrkbench-printers.` followed by your network's name.

**With Cloudflare Tunnel,** in the Cloudflare dashboard:

1. Under **Networking**, **Tunnels**, create a tunnel. Copy the long token from the command it shows you into `.env` as `TUNNEL_TOKEN`. You do not need to run that command.
2. Add a route of the type **Published application**. Choose a name on your domain, and enter `http://control:8930` as the **Service URL**.
3. In `.env`, set the address to `https://` and the name you chose.

### 3. Add your printers

**If you already use the program on a computer,** copy `config.json` and `certificates.json` from its settings folder into `data`. On Windows that folder is `%APPDATA%\wrkbench-printer-mcp`. The print folders in it are ignored here. The second file is how the program recognises your printers. Without it, the program trusts whatever answers at a printer's address the first time it connects, and sends it the access code.

**If not,** start the program once as in the next step. It makes `data/config.json` and stops. Fill in your printers there as described in [Set it up](Controlling-printers.md#set-it-up), then start it again. On Linux you need `sudo` to edit it.

### 4. Start it

Use the line for the address you chose. The first time takes a few minutes:

```
docker compose -f tailscale.yml up -d --build
docker compose -f cloudflare.yml up -d --build
```

Then see what it says, with the same file name:

```
docker compose -f tailscale.yml logs control
```

It says **Ready**, with the address to use. Open the address in a browser. You should see **Sign in to printer control**. A new Tailscale address can take ten minutes to appear.

With Tailscale, open **Machines** in its admin console and choose **Disable key expiry** for `wrkbench-printers`, or it will be signed out after a while.

### 5. Add it to Claude

1. In Claude on the web or the desktop app, open **Customize**, **Connectors** and press **Add custom connector**.
2. Enter your address with `/mcp` at the end.
3. Press **Connect**, and type your password on the page that opens.

It is then in the phone app too, signed in to the same account. In a new chat, ask "what is the X2D doing?", then ask it to turn the light off and on.

## Pause and light from Wrkbench (optional)

Connect the same program to your workspace, and each printer in Wrkbench gets **Pause**, a **Light** switch, print speed, fans and moving by hand. With [a passkey](#approve-with-a-passkey) you can also start, resume and stop prints, set temperatures, dry filament in an AMS, and load and unload filament. Open **Machines** and press **Controls and camera** on the printer's card (**Controls** if its camera is off). Claude is not needed for this.

> **This is new.** It has been connected to a real workspace, but pausing a real print from Wrkbench has not been confirmed yet. The pause and light commands are the ones Claude already uses, which have worked on an X2D. Everything else sends what Bambu Studio sends, but from Wrkbench it has only been tried with pretend printers. Stay beside the printer the first time.

You need an admin or owner account, and the printers must already be connected to Wrkbench through a [bridge](Connecting-printers.md). The two are matched by serial number. Each printer needs **LAN Only Mode** and **Developer Mode** on, as for Claude.

1. [Update the program](#look-after-it) if you set it up before this was added.
2. In Wrkbench, open **Settings**, **Printers**. Under **Printer control**, press **Connect printer control**. It shows an address and a **set-up code** that works once, for 10 minutes.
3. Open the program's own address in a browser and sign in. Under **Wrkbench**, type the address and the code, then press **Connect**.

It then says **Connected to** and your workspace's name. In Wrkbench the badge changes to **Connected**.

![A printer's controls: the camera, the print, Pause, Stop and the light on one side, and the Print, Filament and Move tabs on the other](images/printer-controls.png)

- **Who can use the buttons:** operators, admins and owners. Viewers do not see them, and guest sessions cannot use them. Each use is in **Activity** with the person's name.
- **When they show:** only while the program is connected and the printer is reporting. **Pause** and **Stop** show only while something is printing, and **Resume** when it is paused.
- **Light** is a switch. If your printer does not tell Wrkbench whether its light is on, there are **On** and **Off** buttons instead.
- **Print** tab, **Temperature**: tap a nozzle, the bed or the chamber, choose a temperature with **-** and **+**, and press **Set**. **Turn off** needs no passkey, and shows between prints. The chamber can be set on the H2D, H2D Pro, H2S, X2D and X1E, between prints.
- **Print** tab, **Speed**: **Silent**, **Standard**, **Sport** or **Ludicrous**, while something is printing.
- **Print** tab, **Fans**: slide to change one, in steps of 10%. It is sent when you let go. Only the fans your printer reports are listed, and one the printer runs by itself is greyed out. Changing a fan during a print can spoil it, and the print may set it back.
- **Print** tab, **Spaghetti detection**: **Off**, **Low**, **Medium** or **High**, for the printer's own camera check. Higher notices more, and is wrong more often. It shows only on printers that say they have the check. [Get an alert](Connecting-printers.md#get-alerts-on-your-phone-optional) when it sees something.
- **Filament** tab: what is in each slot. Between prints, tap a slot of an AMS, then press **Load** to feed it into the nozzle or **Unload** to take it back. An outside spool is loaded at the printer. To change which stock a slot is linked to, use the pictures on the printer's card.
- **Filament** tab, **Dry**: on an AMS 2 Pro or AMS HT. See [Dry filament in an AMS](#dry-filament-in-an-ams).
- **Move** tab, between prints: choose **1 mm** or **10 mm**, then press an arrow for the print head or the bed (the nozzle on an A1). The house sends the printer home, and asks you first. If only the arrows are greyed out, the printer does not know where it is: send it home.
- **Look at the plate before you move anything.** Wrkbench cannot tell that a finished print is still on it, and the nozzle can hit it.
- **Pause, light, speed, fans and the arrows act straight away,** with no question first.
- **If something is missing or greyed out,** [update the program](#look-after-it).
- **Nothing else can be done to a printer this way.** The program refuses any other command from Wrkbench.
- **"Not known, look at the printer"** means no answer came back, so it may or may not have happened. It stays on the printer's card after you close the controls. Wrkbench never sends it again by itself. Look before you press again.
- **Pause is not an emergency stop.** If something is wrong, use the printer's own screen or its power switch.

### Approve with a passkey

Starting, resuming and stopping a print, setting a temperature, drying, and loading or unloading filament each show you what will happen first. You then approve with your fingerprint, face or PIN. The printer control program checks that approval itself, so Wrkbench cannot start anything without you.

The first time, on each device that has its own passkey:

1. Add a passkey to your account, if you have none: see [Passkeys](Signing-in.md#passkeys).
2. Press something that needs approving, such as **Stop** or **Set**, then press **Send my passkey**.
3. Press **Open printer control** and sign in with that program's password. Under **Passkeys that can approve**, press **Trust** beside your passkey.
4. Go back to Wrkbench and press **I have trusted it**.

- **Only trust a passkey you are expecting.** Whoever holds it can start and heat your printers.
- **To stop someone approving,** press **Remove** beside their passkey on the program's page. Removing the passkey from their Wrkbench account, or making them a viewer, stops them in Wrkbench too.
- **A question is open for 3 minutes** and counts once. If the printer has changed since you were asked, nothing is sent.
- **Read the question before you approve.** Your passkey proves it was you, not that you read it.

### Dry filament in an AMS

> **New, and only tried with pretend printers so far.** It works on the AMS 2 Pro and AMS HT. Look at the AMS the first time, to see that it has started.

1. Open **Machines**, press **Controls and camera**, then the **Filament** tab.
2. Press **Dry** on the AMS. It suggests a temperature and time that suit everything inside, using Bambu Lab's own figures for each material.
3. Change them with **-** and **+** if you like, then press **Dry** and approve with your passkey.

The AMS then shows the time left, and the printer stops it by itself. Nothing needs to stay open.

- **To stop early,** press **Stop drying**. It needs no passkey. The AMS stays hot for a while.
- **Different filaments in one AMS:** they are all heated together, so the suggestion is the temperature for the one that stands the least heat. You are told which will not dry fully, or may soften, and tick a box before you go on.
- **Limits:** 45 to 65 °C in an AMS 2 Pro, 45 to 85 °C in an AMS HT, and 72 hours.
- **"Cannot dry now"** gives the reason. Often it is power: some need the AMS's own power adapter plugged in. An AMS the print is using cannot dry until the print has finished.
- **If there is no Dry button,** [update the program](#look-after-it). If it still does not show, the printer does not say that it can be asked from here.

### Sliced files from Wrkbench

With the program connected, you can add a sliced file from any device without opening the program's own address.

> **New, and only tried with pretend printers so far.**

1. In Bambu Studio, slice the plate and use **Export plate sliced file**.
2. In Wrkbench, open **Machines** and press **Sliced files**, then **Add file**.
3. Keep Wrkbench open until it says **Added**. You can move to other screens in it meanwhile. On a phone, keep the screen on.

Each file shows the slicer's picture, the printer it was sliced for, the time, the weight and the filaments. **Look at every layer** opens the program's own page, which asks for its password.

- **To print one,** press **Print** beside it. See [Print a sliced file](#print-a-sliced-file). You can also ask Claude, as before.
- **If the connection drops,** it carries on from where it stopped. After about a minute without a connection it gives up, and you add the file again.
- **The file stays in your workshop.** It passes through Wrkbench on its way to the program, and Wrkbench keeps no copy.
- **A file is never replaced.** A second one with the same name gets a number, such as "Bracket (2)".
- **Limits:** 500 MB for one file and 5 GB for all of them. One file is added at a time.
- **To delete a file,** open the program's own address and press **Delete**. Wrkbench cannot delete one.
- **Who can add files:** operators, admins and owners. Viewers can see the list. Guest sessions can do neither.

### Print a sliced file

> **New, and only tried with pretend printers so far.** Starting works on the H2D and X2D only. Use a small print first and stay beside the printer.

1. Open **Machines**, press **Sliced files**, then **Print** beside the plate. If more than one printer fits, choose one.
2. Check the spool chosen for each filament. They are matched by material and colour, and you can pick another.
3. Look at the plate, yourself or through the camera. It must be empty and clean. Wrkbench cannot tell.
4. Press **Print** and approve with your passkey.

![The question before a print: what the file says, the spool for each filament, the camera and the Print button](images/print-a-file.png)

The file is then copied to the printer, which can take a few minutes, and starts by itself. The printer's card says how it is going. Until it starts, **Call off the print** under **Controls and camera** stops it. If anything about the printer changes during the copy, nothing starts and the card says why.

One workspace has one printer control program. To stop it, press **Disconnect** in Wrkbench or on the program's own page. Connecting another one with a new code replaces the first.

## Move over from the version on your computer

Do this once the Docker version answers. Leaving both in place means two programs can command the same printer, and a start being copied by one cannot be called off from the other.

- **Claude desktop app:** quit the app fully. Take the `wrkbench-printers` part out of `claude_desktop_config.json`, and the comma before it. Keep everything else, then open the app again.
- **Claude Code:** in the folder where you added it, run these two commands with your own address. Then type `/mcp` in Claude Code and sign in:

  ```
  claude mcp remove wrkbench-printers
  claude mcp add --transport http wrkbench-printers https://your-address/mcp
  ```

## Look after it

- **Update it:** run `git pull`, then the same start command again. Your settings and files stay in `data`.
- **Change the password:** change it in `.env` and run the start command again. Everything is signed out, Claude included, so connect it again.
- **Cut Claude off at once:** run `docker compose -f tailscale.yml down`, with the file name you use. A print that is already running carries on.
- **Move it to another machine:** stop it on the old one first. Copy the `.env` file and the `data` folder across, then start it there.
- **Try it without a printer:** add the line `command: serve --simulate` under `control:` in the file you start it with.

## Keep it safe

- Anyone with the password can approve prints, heat the printer and choose whose passkeys are trusted. Use a password manager, and do not share it.
- Never let Claude open or answer the approval page for you, for example through a browser it controls.
- The `data` folder holds your printers' access codes, and `.env` holds the password. Treat both like passwords.
- After ten wrong passwords, nobody can sign in for 15 minutes. What is already signed in keeps working.

## When something is wrong

| What you see | Likely cause and what to do |
| --- | --- |
| The address does not open | Look at the logs of `tailscale` or `cloudflared` in place of `control`. With Tailscale, check **MagicDNS**, **HTTPS Certificates** and **Funnel** are on |
| "The settings file needs fixing" in the logs | It names the part of `data/config.json` that is wrong |
| "Nothing was done" after typing the password | The address in `.env` is not exactly the one in your browser |
| "Too many wrong passwords" | Wait 15 minutes |
| Claude says it cannot connect | Open the address yourself first. If that works, check the connector ends in `/mcp`, then disconnect and connect it again |
| Wrkbench has no **Pause** or light buttons | In **Settings**, **Printers**, check **Printer control** says **Connected**. The printer must be in the program's own settings with the same serial number, and your role must be operator or above |
| "Nothing was sent: that took too long" | More than 3 minutes passed, or someone else asked about the same printer. Press **Try again** |
| "The passkey's answer does not hold up" | Press **Try again**. If it keeps happening, press **Remove** beside the passkey on the program's page and send it again |
| **Sliced files** says printer control needs an update | The program is older than this feature. [Update it](#look-after-it) |
| **No longer accepted by** on the program's page | It was disconnected in Wrkbench, or another one took its place. Press **Disconnect**, then connect it with a new code |
| **Not connected to**, and "Another copy of this program" | The program is running in two places with the same `data` folder. Stop the one you do not need |
| "Could not reach" the printer | The machine running Docker must be on the printer's network. Check the printer's address has not changed |
