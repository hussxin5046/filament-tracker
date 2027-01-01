# AMS and spools

What you get on the **Machines** page once a printer is [connected](Connecting-printers.md), and how the spools in its AMS get tied to items in stock.

## What appears by itself

For each connected printer, Wrkbench creates and keeps up to date:

- **One piece of attached hardware per AMS** (AMS, AMS Lite, AMS 2 Pro, AMS HT), with the right number of slots. An outside spool holder appears the first time something is on it.
- **Readings**: humidity (or the printer's 1 to 5 dryness scale on models that only give that) and temperature. A drying AMS shows what it is doing, for example "Drying PETG at 65 °C, about 11 h 56 min left". When the cycle ends, or is stopped, the spools in that AMS get today's date in their "Last dried" field, if your filament category has one. You can also [start drying from Wrkbench](Printer-control-in-Docker.md#dry-filament-in-an-ams).
- **What is in each tray**: material, type (for example "PLA Basic"), colour, and for tagged spools the brand and how much is left.
- **Which tray is feeding** during a print, marked with an orange edge.

These units say "read from the printer". Their slot count cannot be edited and they cannot be deleted while the printer is connected, because the printer would put them straight back.

If you had already entered an AMS by hand on that machine with the same number of slots, Wrkbench takes it over rather than making a second one, and keeps what you had loaded in it.

## Tagged and untagged spools

Bambu Lab's own spools carry a tag (RFID) that the AMS reads. Everything else does not.

| | Tagged spool | Untagged spool |
| --- | --- | --- |
| Printer knows | Material, type, colour, size, percent left, and exactly which spool it is | Only the material and colour set on the printer |
| First time loaded | One tap to link or add it | One tap to link or add it |
| Every time after | Loaded into its slot by itself, wherever you put it | Stays linked while it sits there; link again after it has been swapped, or [scan it before inserting](Spool-tags.md#scan-then-insert) |

## Reading the picture

**Machines** draws each AMS as a box with its spools in slots 1 to 4, an AMS HT as a box for one, and an outside spool on a bare stand marked **Ext**. The slot with an orange outline and the word **Feeding** is the one the printer is using now. **Locations** shows the same pictures, smaller and grouped by printer, under **In machines**.

The filament on a linked spool is drawn from your stock figure. For a spool that is not linked it is drawn from what the printer reports. When neither is known it is drawn three quarters full.

## Linking a spool: the one tap

A slot that says **Link to stock** holds a spool Wrkbench has not been told about.

1. On **Machines**, tap the slot.
2. The dialog shows what the printer reports.
3. Choose one:
   - **Choose from stock**: pick the item this spool is. The list puts the best matches first (same material and a close colour are marked "matches what the printer reports").
   - **Pick from catalogue** (admins): opens the built-in filament catalogue, already narrowed to the printer's material. Choose the product (brand and line); the colour closest to what the printer reports is chosen for you, and you can change it. Adding it creates the item, in your filament category, with the catalogue's details (brand, spool size, density, temperatures) and puts it in the slot. The printer cannot tell the brand of a spool without a tag, so choosing the product is yours; prices are not in the catalogue.
   - **Add as a new spool** (admins): a short form with the material (the nearest one the category offers, so PETG HF becomes PETG), colour and brand filled in from what the printer reads. Say how much is left and save. The name, temperatures and the printer under **Fits these machines** are filled in too, under **More details**. It is placed in the slot for you.

After **Choose from stock** or **Pick from catalogue**, Wrkbench asks [how much is left](Inventory.md#how-much-is-left) on the spool, starting from the printer's figure when it has one. Press **Keep … g** if the figure is already right.

![The slot dialog: what the printer reports, then link or add](images/slot-dialog.png)

If the spool has a tag, linking teaches Wrkbench that tag. From then on that spool is recognised by itself in any slot of any connected printer. If the tag already belongs to another item, or the item you chose already has a tag or an NFC sticker, Wrkbench asks first: **Load only** links the slot and leaves the tags alone, **Load and move the tag** does both.

Operators can link spools from stock. Adding a new item needs an admin, as it does everywhere else.

## Starting from the spool instead

The same link can be made from the spool's side, which suits a spool you are holding:

- Open the spool (scan its [label](Labels-and-scanning.md) or [tag](Spool-tags.md), or find it in Inventory) and press **Load into…** to pick its slot from a list, best matches first.
- Or press **Next into** and the printer's name, then put the spool in: the tray that changes is linked to it by itself. This is **scan, then insert**, and it is the way to tell the printer's untagged spools apart. See [Spool tags](Spool-tags.md#scan-then-insert).
- Or take it out and carry it over: a spool taken out where it is kept (tapped at a [location display](Location-displays.md), or with **Take out** on the spool) is on the move, and when the printer reports a spool that fits it, the two are linked. See [Into a printer](Location-displays.md#into-a-printer).

A spool with an NFC sticker is still an untagged spool to the printer, which cannot read the sticker.

## Taking a spool out

When a tray has been empty for about half a minute, its slot is unloaded. (The wait is there because trays can briefly read as empty while the AMS is checking a tag.) Unloading never changes stock.

**A spool is in one place at a time.** Loading it takes it off its shelf, and Wrkbench does not remember which shelf that was. Once it comes out of the slot it is **On the move** until you put it away: move it to a [location](Locations.md#put-things-away), or tap it on a [display](Location-displays.md). The same goes for a spool that another one replaces in its slot. Putting a loaded spool away in a location unloads it.

## When Wrkbench leaves things alone

- **Your choice stands until the spool changes.** If you load a slot by hand, the printer's reading does not override it. Only when the tray physically holds something else does the slot follow the printer again.
- **A swap to something that could still be the same item keeps the link.** Same material and nearly the same colour counts as the same spool. A different material, or a clearly different colour, unloads the slot so you can link the new one.
- **A tag always wins.** If the printer reads a tag that belongs to a known item, that item is loaded, even over a manual choice.
- **One item is only ever in one place.** Loading it somewhere moves it there, from another slot or from its shelf.

Each automatic load or unload is written to **Activity** with the printer's name as who did it.

## How much is left

For tagged spools the printer reports a percentage, in whole percent (about 10 g steps on a 1 kg spool). Wrkbench shows it but does not change your stock figure by itself.

When the printer's figure and your stock disagree, tap the slot, press **Printer says … g** and then **Set**. It is an ordinary stock adjustment: it shows in the item's history and in Activity, and an admin can undo it. Operators are offered it only when it lowers the figure, as with any stock change they make.

Prints take the filament they use from stock by themselves: see [Prints and filament use](Prints-and-filament-use.md). This is for when the two figures have drifted apart.

## When the printer is not reporting

The grey panel says why and how old the figures are:

| It says | Meaning |
| --- | --- |
| **Bridge offline** | The bridge program is not connected. Figures are the last ones it sent |
| **Printer not reachable** | The bridge is running but cannot reach the printer (off, asleep, or off the network) |
| **Needs access code** | The bridge has no working code for this printer. Enter it under **Settings**, **Printers**, **Access code** |
| **Waiting for the printer** | Connected a moment ago; nothing heard yet |

Slots keep showing what was last seen. Nothing is unloaded because a printer or bridge went quiet.
