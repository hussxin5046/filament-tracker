# Backups, import and export

Everything is under **Settings**, **Import / export**. Exporting is open to every member; importing needs an admin.

![Import and export under Settings](images/import-export.png)

## Export

| Export | What you get | Use it for |
| --- | --- | --- |
| **Whole workspace (JSON)** | Categories and their fields, units, suppliers, locations, machine types, machines and their attached hardware, inventory, maintenance tasks and their service history, projects, and jobs | A backup you keep yourself, or copying a workspace into another one |
| **Inventory (CSV)** | One row per item, with a column for every custom field | Opening your stock in a spreadsheet |

The workspace export does **not** include members, the activity log, job requests and their uploaded files, connected printers, location displays, or items that were deleted but kept for the jobs that used them. A spool that was on the move comes back with no location.

### Export only some parts

To leave things out of the workspace file, press **Choose what to export** on the **Whole workspace (JSON)** card, tick the parts you want, and press **Download JSON**. The parts are **Categories and fields**, **Units**, **Suppliers**, **Locations**, **Machines**, **Inventory**, **Maintenance** and **Jobs and projects**.

A part brings along what it points at, so the file still imports whole. Ticking **Inventory** also ticks its categories, units, suppliers and locations; **Maintenance** needs **Machines**; **Jobs and projects** needs **Machines** and **Inventory**. Unticking a part unticks whatever needs it. The file is saved with `-selection` at the end of its name and imports the same way as a whole workspace file.

Inventory and machines are linked only loosely, so neither brings the other. Export inventory without machines and the items no longer say which machines they fit; export machines without inventory and their material slots come back empty. The dialog warns you when your choice does this.

Both exports carry each spool's tag (the one a printer reads, or the serial of its NFC sticker; the CSV column is `tag_id`), so a restore does not untie them.

## Import a workspace file

**Workspace file (JSON)** merges a file exported from Wrkbench into the current workspace. Categories, units, suppliers, locations, machine types and machines that already exist with the same name are reused, and a maintenance task that is already there is not added twice; items, projects and jobs are added as new. An imported project keeps the target margin it was using, even if this workspace's is different.

Prices and costs are never converted. A file with amounts in one currency is refused by a workspace that uses another.

A job can have used an item that was deleted later, which the file leaves out. The job is still added, with its costs, and the import lists each material it had to leave behind, with the job it belongs to.

To start fresh from a backup, create a new blank workspace with the same **Currency** and import the file into it.

**Printed labels and written stickers** point at an item or location by its id. An import gives items and locations the same ids back whenever nothing else in that Wrkbench holds them, so restoring a backup into an emptied Wrkbench leaves every [label](Labels-and-scanning.md) and [spool tag](Spool-tags.md) working. Importing next to the originals (a second copy in the same Wrkbench) makes new ids for the copies, and the labels keep pointing at the originals. A tag that an item already in the workspace carries stays with that item.

## Import items from a spreadsheet

**Items (CSV)** adds items from a CSV file, which any spreadsheet program can save.

- The file needs a `name` column.
- Optional columns: `type` (the category), `sku`, `quantity`, `unit`, `capacity` (the full or pack size), `min_quantity`, `unit_cost`, `unit_cost_currency`, `supplier`, `location`, `notes`, `tag_id`, plus any custom field by its label (for example `Colour` or `Diameter`).
- Write dates as year-month-day, such as `2026-04-03`. A row with any other date is skipped and listed, because 03/04 means different days in different countries.
- `unit_cost_currency` says which currency the price is in, such as `GBP`. Leave it out and prices are taken to be in the workspace's own currency. A row priced in any other currency is skipped and listed.
- Choose a **Category for rows without a type column**.

The easiest way to get the columns right is to export your inventory as CSV first and use that file as a template.

## Keeping a real backup

The JSON export covers one workspace and leaves some things out (see above). If you run Wrkbench yourself, the complete backup is the server's data folder, which holds the database and every uploaded file. Wrkbench can save a copy of both to storage somewhere else every night, and put one back. See [Self-hosting](Self-hosting.md#backups).

If someone else runs Wrkbench for you, ask them how it is backed up, and export your workspace now and then as well.
