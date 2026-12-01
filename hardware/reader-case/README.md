# Case for a tag reader with no screen

A printable case that holds an ESP32 dev board and the red PN532 tag reader side by side: the dev board standing on end on the left with its USB socket at the bottom, the reader behind a plain panel on the right, under a ring that shows where to hold a spool. Above the ring a thin window lets a status light shine through.

![The shell from the front and from the back, and the inside of the lid](preview.png)

Outside it is about 94 x 60 x 34 mm. It is that deep because the dev board's pins face the back with jumper wires pushed onto them.

## Files

| File | What it is |
| --- | --- |
| `shell.stl`, `shell.step` | The front and sides. Print face down, no supports |
| `lid.stl`, `lid.step` | The back, with posts that press the boards against the front. Print flat side down, no supports |
| `fit_test.stl`, `fit_test.step` | The front 9 mm of the shell, to check the fit before printing the whole shell |
| `case.py` | The model. Every size is a setting at the top; running it writes the files above |

## Before you print

**The sizes have not been checked against real boards.** They are the commonly published ones, and ESP32 dev boards differ between makers: a 30-pin board is about 52 mm long and a 38-pin one about 55 mm. The case has not been printed.

1. With calipers, check the settings marked `MEASURE` at the top of `case.py`: the dev board's width and length, how much bare board it has at each corner, where its USB socket sits, the reader's width and height, and the status light's round board.
2. Change any that differ, then run `pip install cadquery` and `python case.py`.
3. Print `fit_test.stl` and try the boards in it. The dev board should sit on its four corner rests, parts down, with its USB socket at the opening; the reader should drop in under its rail; the light should drop into its collar.
4. Print the shell and the lid.

Print the shell in a light colour if you fit a status light: it shines through 0.6 mm of the front. White or natural works best; black lets nothing through.

## Putting it together

You need four M3 x 12 screws. They cut their own thread in the shell's corner posts.

1. Wire the reader, and the buzzer and status light if you have them, to the dev board (see [A tag reader with no screen](../../docs/wiki/Location-displays.md#a-tag-reader-with-no-screen)).
2. Lay the shell face down. Drop the status light into its collar, light down, with its wires leaving through the gap in the collar. A dab of hot glue keeps it there.
3. Drop the reader in under the ring, flat side down.
4. Drop the dev board onto its rests, parts down and pins up, with its USB socket at the opening in the bottom wall.
5. Stick the buzzer inside the right wall with foam tape, near the three small holes.
6. Tuck the wires over the low wall between the boards, put the lid on and fit the four screws.

Mount it with double-sided foam tape on the lid, with the USB cable leaving downwards. The screws go in from the back, so fit them before it goes on the machine.

## Good to know

- The reader reads through the 1.6 mm front. Keep `FRONT_T` under 2 mm, and do not print the shell in a filament with metal or carbon in it.
- `PIN_ROOM` is the space behind the dev board for its pins and the jumper wires on them. Wires soldered to the board need far less: lower it for a slimmer case.
- The lid's two posts press on the middle of the dev board's back, between its rows of pins. Keep the wires to either side of them.
- Without a status light the window is just a thin spot in the front; nothing needs changing.
- PETG or PLA both work.
