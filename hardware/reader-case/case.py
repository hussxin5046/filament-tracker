"""
A case for a tag reader with no screen: a plain ESP32 dev board and the red PN532 board side by side, with a
window for a status light above the reader.

Run it to write the files to print:

    pip install cadquery
    python case.py

Two parts, printed without supports:
  - shell: the front and sides. Print it face down. The reader sits behind the plain panel under the ring; the
           status light shines through a thin window above it; the dev board stands beside them on four corner
           rests, with its USB socket at an opening in the bottom wall. Everything drops in from the back.
  - lid:   the back. Posts on it press the boards against the front. Four M3 x 12 screws go through it into
           the shell's corners.

Every size is a setting below. The boards' sizes are the commonly published ones, NOT measured from the boards
this is for, and dev boards differ between makers: check the ones marked MEASURE with calipers, then print
fit_test first (the front of the shell, half an hour of printing) and try the boards in it before printing the
shell.

Positions are in millimetres, looking at the front: x to the right, y up, z towards the back.
"""

import cadquery as cq

# ---- The ESP32 dev board (a 30-pin "DevKit V1" by default) ---------------------------------------
# It stands on end, parts facing the front, header pins facing the back, USB socket at the bottom.
ESP_W = 28.5        # MEASURE: board width (a 38-pin board is about the same)
ESP_L = 52.0        # MEASURE: board length (a 38-pin board is about 55)
PCB_T = 1.6         # board thickness
COMP_H = 6.0        # how far the board's front face stands off the case's front: room for its parts and the USB plug
PIN_ROOM = 22.0     # behind the board: header pins with jumper wires pushed on, and the wires' bend
REST = 3.0          # MEASURE: how much bare board there is at each corner for a rest to sit under
USB_W = 12.5        # the opening for the USB plug, wide enough for its moulded grip
USB_DX = 0.0        # MEASURE: the socket's centre right (+) or left (-) of the middle of the board's bottom edge

# ---- The tag reader (red PN532 "NFC Module V3") --------------------------------------------------
PN_W = 42.7         # MEASURE
PN_H = 40.4         # MEASURE

# ---- The status light (one round WS2812 board, about 10 mm across) -------------------------------
LIGHT_PCB_D = 10.4  # MEASURE: the light's little round board, plus a little
LIGHT_D = 8.0       # the window it shines through
LIGHT_T = 0.6       # what is left of the front at the window: thin enough for the light to show through
COLLAR_T = 1.2
COLLAR_H = 3.0

# ---- The case -----------------------------------------------------------------------------------
CLEAR = 0.3         # gap around each board, for a printer's tolerance
WALL = 2.0
FRONT_T = 1.6       # also what the reader reads through: keep it under 2 mm
LID_T = 2.4
PAD = 7.0           # room at each end for the screw posts
GAP = 4.0           # between the two boards
CORNER_R = 3.0
BOSS_D = 7.0
PILOT_D = 2.8       # an M3 screw cuts its own thread in this
SCREW_D = 3.4       # an M3 screw passes through this
HEAD_D = 6.2        # recess for the screw's head in the lid
POST_D = 6.0
RAIL_T = 1.2
RAIL_H = 3.0
RING_D = 30.0       # the "tap here" ring on the front, over the reader's aerial
SOUND_D = 2.0       # three holes in the side wall, to let a buzzer be heard

# ---- Worked out from the settings -----------------------------------------------------------------
DEPTH = COMP_H + PCB_T + PIN_ROOM                   # inside, front to back
LIGHT_BAND = LIGHT_PCB_D + 2 * COLLAR_T + 1.0       # the strip above the reader that the light sits in
INNER_W = PAD + (ESP_W + 2 * CLEAR) + GAP + (PN_W + 2 * CLEAR) + PAD
INNER_H = max(ESP_L + 2 * CLEAR, PN_H + 2 * CLEAR + RAIL_T + LIGHT_BAND)
ESP_X0 = PAD                                        # left edge of the dev board's pocket
ESP_CX = ESP_X0 + CLEAR + ESP_W / 2
PN_X0 = ESP_X0 + ESP_W + 2 * CLEAR + GAP            # left edge of the reader's pocket
PN_CX = PN_X0 + CLEAR + PN_W / 2
PN_CY = CLEAR + PN_H / 2
LIGHT_CY = PN_H + 2 * CLEAR + RAIL_T + LIGHT_BAND / 2
BOSSES = [(BOSS_D / 2, BOSS_D / 2), (BOSS_D / 2, INNER_H - BOSS_D / 2), (INNER_W - BOSS_D / 2, BOSS_D / 2), (INNER_W - BOSS_D / 2, INNER_H - BOSS_D / 2)]
FIT_TEST_Z = COMP_H + PCB_T + 1.5                   # how much of the shell's depth the fit test keeps


def box(x0, y0, z0, w, h, d):
    """A block from its lowest corner."""
    return cq.Workplane("XY").box(w, h, d, centered=False).translate((x0, y0, z0))


def cylinder(x, y, z0, diameter, length):
    return cq.Workplane("XY").circle(diameter / 2).extrude(length).translate((x, y, z0))


def make_shell():
    outer = box(-WALL, -WALL, -FRONT_T, INNER_W + 2 * WALL, INNER_H + 2 * WALL, FRONT_T + DEPTH).edges("|Z").fillet(CORNER_R)
    shell = outer.cut(box(0, 0, 0, INNER_W, INNER_H, DEPTH))

    # Posts in the four corners for the lid's screws.
    for x, y in BOSSES:
        post = cylinder(x, y, 0, BOSS_D, DEPTH)
        # Square the post into its corner so there is no sliver of a gap behind it.
        corner = box(0 if x < INNER_W / 2 else INNER_W - BOSS_D / 2, 0 if y < INNER_H / 2 else INNER_H - BOSS_D / 2, 0, BOSS_D / 2, BOSS_D / 2, DEPTH)
        shell = shell.union(post).union(corner)
    for x, y in BOSSES:
        shell = shell.cut(cylinder(x, y, 1.0, PILOT_D, DEPTH))

    # A low wall between the boards: it keeps each in its own pocket, and the wires cross over it.
    shell = shell.union(box(PN_X0 - GAP, 0, 0, GAP, INNER_H, COMP_H))

    # The dev board's four corner rests. Each is a block that the board's corner is then cut out of, which leaves
    # a step for the board to sit on and a lip round it that keeps it in place.
    board_x0, board_y0 = ESP_X0 + CLEAR, CLEAR
    lip = RAIL_T + CLEAR
    rests = None
    for x in (board_x0 - lip, board_x0 + ESP_W - REST):
        for y in (board_y0 - CLEAR, board_y0 + ESP_L - REST):
            block = box(x, y, 0, REST + lip, REST + lip, COMP_H + PCB_T + 1.0)
            rests = block if rests is None else rests.union(block)
    rests = rests.cut(box(board_x0 - CLEAR, board_y0 - CLEAR, COMP_H, ESP_W + 2 * CLEAR, ESP_L + 2 * CLEAR, PCB_T + 2.0))
    rests = rests.intersect(box(0, 0, 0, INNER_W, INNER_H, DEPTH))
    shell = shell.union(rests)

    # A rail above the reader, which sits against the bottom wall.
    shell = shell.union(box(PN_X0, PN_H + 2 * CLEAR, 0, PN_W + 2 * CLEAR, RAIL_T, RAIL_H))

    # The status light: a collar that holds its round board face down, over a window where the front is thin.
    collar = cylinder(PN_CX, LIGHT_CY, 0, LIGHT_PCB_D + 2 * COLLAR_T, COLLAR_H).cut(cylinder(PN_CX, LIGHT_CY, -0.1, LIGHT_PCB_D, COLLAR_H + 0.2))
    # A gap in the collar towards the dev board, for the light's three wires.
    collar = collar.cut(box(PN_CX - LIGHT_PCB_D / 2 - COLLAR_T - 0.1, LIGHT_CY - 2.5, 1.0, COLLAR_T + 1.0, 5.0, COLLAR_H))
    shell = shell.union(collar)
    shell = shell.cut(cylinder(PN_CX, LIGHT_CY, -(FRONT_T - LIGHT_T), LIGHT_D, FRONT_T))

    # A shallow ring on the front showing where to hold a spool.
    ring = cylinder(PN_CX, PN_CY, -FRONT_T - 0.01, RING_D, 0.41).cut(cylinder(PN_CX, PN_CY, -FRONT_T - 0.02, RING_D - 2.4, 0.5))
    shell = shell.cut(ring)

    # An opening in the bottom wall for the USB plug, under the dev board.
    shell = shell.cut(box(ESP_CX + USB_DX - USB_W / 2, -WALL - 0.1, 0.6, USB_W, WALL + 0.2, COMP_H + 1.4))

    # Three small holes in the right wall, near the back, so a buzzer inside is heard.
    for dy in (-6, 0, 6):
        hole = cq.Workplane("YZ").circle(SOUND_D / 2).extrude(WALL + 0.2).translate((INNER_W - 0.1, INNER_H / 2 + dy, DEPTH - 8))
        shell = shell.cut(hole)
    return shell


def make_lid():
    z0 = DEPTH
    lid = box(-WALL, -WALL, z0, INNER_W + 2 * WALL, INNER_H + 2 * WALL, LID_T).edges("|Z").fillet(CORNER_R)

    # Two posts that press the dev board onto its rests, down the middle of its back between the rows of pins.
    esp_gap = PIN_ROOM - 0.2
    for dy in (0.3, 0.7):
        lid = lid.union(cylinder(ESP_CX, CLEAR + ESP_L * dy, z0 - esp_gap, POST_D, esp_gap))
    # Two posts that press the reader against the front, at opposite corners where the board is bare.
    pn_gap = DEPTH - PCB_T - 0.2
    for dx, dy in ((3.5, PN_H - 3.5), (PN_W - 3.5, 3.5)):
        lid = lid.union(cylinder(PN_X0 + CLEAR + dx, CLEAR + dy, z0 - pn_gap, POST_D, pn_gap))

    for x, y in BOSSES:
        lid = lid.cut(cylinder(x, y, z0 - 0.1, SCREW_D, LID_T + 0.2))
        lid = lid.cut(cylinder(x, y, z0 + LID_T - 1.4, HEAD_D, 1.5))
    return lid


def boards():
    """Stand-ins for the boards, where the case holds them: used to check nothing collides."""
    esp = box(ESP_X0 + CLEAR, CLEAR, COMP_H, ESP_W, ESP_L, PCB_T)
    reader = box(PN_X0 + CLEAR, CLEAR, 0, PN_W, PN_H, PCB_T)
    light = cylinder(PN_CX, LIGHT_CY, 0, LIGHT_PCB_D - 0.2, PCB_T)
    return (("dev board", esp), ("reader", reader), ("status light", light))


if __name__ == "__main__":
    shell = make_shell()
    lid = make_lid()
    fit_test = shell.intersect(box(-WALL - 1, -WALL - 1, -FRONT_T - 1, INNER_W + 2 * WALL + 2, INNER_H + 2 * WALL + 2, FRONT_T + 1 + FIT_TEST_Z))

    for name, board in boards():
        for part_name, part in (("shell", shell), ("lid", lid)):
            clash = board.intersect(part).val().Volume()
            assert clash < 0.01, f"The {name} collides with the {part_name} ({clash:.2f} mm3)"
    assert shell.intersect(lid).val().Volume() < 0.01, "The lid collides with the shell"
    # The dev board must have something to sit on: each corner rest reaches up to the board's front face.
    under = box(ESP_X0 + CLEAR, CLEAR, COMP_H - 0.5, ESP_W, ESP_L, 0.5).intersect(shell).val().Volume()
    assert under > 4 * (REST - 0.5) ** 2 * 0.5 * 0.9, "The dev board's corner rests are missing"

    for name, part in (("shell", shell), ("lid", lid), ("fit_test", fit_test)):
        cq.exporters.export(part, f"{name}.stl", tolerance=0.02, angularTolerance=0.2)
        cq.exporters.export(part, f"{name}.step")
    size = shell.union(lid).val().BoundingBox()
    print(f"Outside: {size.xlen:.1f} x {size.ylen:.1f} x {size.zlen:.1f} mm")
    print(f"Inside depth {DEPTH:.1f} mm")
