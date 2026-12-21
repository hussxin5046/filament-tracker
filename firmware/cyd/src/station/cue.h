// What a board with no screen says with the light on the board, an optional buzzer and an optional coloured
// status light. The lights show how the reader is doing while nothing is tapped; a tap is answered with a short
// tune and a matching flash, so tagging in can be told from tagging out without looking. While all is well the
// status light shows what is given to ready(): how the printer beside the reader is doing, and in yellow whether
// anything in the workshop is low on stock or overdue for maintenance.
#pragma once

#include <stdint.h>

#include "wb_core.h"

namespace cue {

/** The light while nothing else is happening. */
enum class Idle : uint8_t {
  NeedsSetup,  // slow blink, purple: no Wi-Fi or server saved, or its key was refused
  Busy,        // quick blink, dim white: joining Wi-Fi, waiting for the server, or installing firmware
  Ready,       // steady, in the colour given to ready(), with the workshop's yellow signal if there is one
  Offline,     // a short purple flash every two seconds: Wrkbench cannot be reached
  NoReader,    // two purple flashes, then a pause: the PN532 this board has had did not answer
  Finding,     // white flicker: someone is looking for a spool kept here
};

/** A short answer, played once over the idle light. */
enum class Sound : uint8_t {
  Read,     // a tick: the tag was read and is being looked up
  In,       // two notes going up, one long green flash: put away here
  Out,      // two notes going down, two white flashes: taken out
  Refused,  // three low notes, three red flashes: nothing was changed
  Find,     // three quick high notes: a spool kept here is being looked for
};

void begin();
void idle(Idle state);
/** What the status light shows while the reader is ready: the printer's colour (0xRRGGBB) and the workshop's signal. */
void ready(uint32_t colour, wb::Workshop signal);
void play(Sound sound);
/** Call often from loop(): it never waits. */
void tick();

}  // namespace cue
