#include "cue.h"

#include <Adafruit_NeoPixel.h>
#include <Arduino.h>

// The light: GPIO 2 is the blue one most ESP32 dev boards carry. The buzzer is optional (a passive piezo between
// its pin and GND); -1 leaves it out. So is the status light: one or more WS2812 ("NeoPixel") lights in a row on
// one data pin, all showing the same colour.
#ifndef WB_LED_PIN
#define WB_LED_PIN 2
#endif
#ifndef WB_LED_ON
#define WB_LED_ON HIGH
#endif
#ifndef WB_BUZZER_PIN
#define WB_BUZZER_PIN 25
#endif

#ifndef WB_LIGHT_PIN
#define WB_LIGHT_PIN 4
#endif
#ifndef WB_LIGHT_COUNT
#define WB_LIGHT_COUNT 1
#endif
#ifndef WB_LIGHT_BRIGHTNESS
#define WB_LIGHT_BRIGHTNESS 60  // of 255
#endif

namespace cue {
namespace {

constexpr int BUZZER_CHANNEL = 0;

// Status light colours, 0xRRGGBB. Purple is the reader asking for attention, so it is never mistaken for the printer.
constexpr uint32_t WHITE = 0xFFFFFF, GREEN = 0x00FF00, RED = 0xFF0000, PURPLE = 0x8000FF, DIM = 0x181818;

Adafruit_NeoPixel *pixels = nullptr;

/** One step of a tune or a blink: a note (0 for silence), the light, and how long. */
struct Step {
  uint16_t hz;
  bool light;
  uint16_t ms;
};

// Every answer starts and ends dark, so it stands out from a steady "ready" light.
const Step READ[] = {{2400, false, 40}};
const Step IN[] = {{0, false, 150}, {1319, true, 120}, {1976, true, 260}, {0, true, 320}, {0, false, 250}};
const Step OUT[] = {{0, false, 150}, {1976, true, 120}, {0, false, 90}, {1319, true, 260}, {0, false, 250}};
const Step REFUSED[] = {{0, false, 150}, {440, true, 130}, {0, false, 90}, {440, true, 130}, {0, false, 90}, {440, true, 130}, {0, false, 250}};
const Step FIND[] = {{0, false, 100}, {2400, true, 70}, {0, false, 70}, {2400, true, 70}, {0, false, 70}, {2400, true, 70}, {0, false, 150}};

// Idle lights, each repeated for as long as it applies.
const Step NEEDS_SETUP[] = {{0, true, 1000}, {0, false, 1000}};
const Step BUSY[] = {{0, true, 200}, {0, false, 200}};
const Step READY[] = {{0, true, 1000}};
const Step OFFLINE[] = {{0, true, 100}, {0, false, 1900}};
const Step NO_READER[] = {{0, true, 100}, {0, false, 150}, {0, true, 100}, {0, false, 1650}};
const Step FINDING[] = {{0, true, 60}, {0, false, 60}};

struct Sequence {
  const Step *steps;
  size_t count;
  uint32_t colour;  // the status light's colour while a step's light is on
};

template <size_t N>
constexpr Sequence sequence(const Step (&steps)[N], uint32_t colour) {
  return {steps, N, colour};
}

Sequence idleNow = sequence(BUSY, DIM);
Sequence playing = {nullptr, 0, 0};
uint32_t readyColour = DIM;
uint32_t shown = 0xFF000000;  // not a colour: nothing sent to the status light yet
size_t at = 0;
uint32_t stepEnds = 0;
bool started = false;

void apply(const Step &step) {
  digitalWrite(WB_LED_PIN, step.light ? WB_LED_ON : !WB_LED_ON);
  const Sequence &current = playing.steps ? playing : idleNow;
  const uint32_t colour = step.light ? (current.steps == READY ? readyColour : current.colour) : 0;
  if (pixels && colour != shown) {
    pixels->fill(colour);
    pixels->show();
    shown = colour;
  }
  if (WB_BUZZER_PIN >= 0) ledcWriteTone(BUZZER_CHANNEL, step.hz);
  stepEnds = millis() + step.ms;
}

void restart(Sequence next, bool once) {
  if (once) playing = next;
  at = 0;
  apply(next.steps[0]);
}

}  // namespace

void begin() {
  pinMode(WB_LED_PIN, OUTPUT);
  if (WB_BUZZER_PIN >= 0) {
    ledcSetup(BUZZER_CHANNEL, 2000, 8);
    ledcAttachPin(WB_BUZZER_PIN, BUZZER_CHANNEL);
    ledcWriteTone(BUZZER_CHANNEL, 0);
  }
  if (WB_LIGHT_PIN >= 0) {
    pixels = new Adafruit_NeoPixel(WB_LIGHT_COUNT, WB_LIGHT_PIN, NEO_GRB + NEO_KHZ800);
    pixels->begin();
    pixels->setBrightness(WB_LIGHT_BRIGHTNESS);
  }
  started = true;
  restart(idleNow, false);
}

void ready(uint32_t colour) {
  if (colour == readyColour) return;
  readyColour = colour;
  if (started && !playing.steps && idleNow.steps == READY) restart(idleNow, false);
}

void idle(Idle state) {
  Sequence next = sequence(READY, DIM);
  switch (state) {
    case Idle::NeedsSetup: next = sequence(NEEDS_SETUP, PURPLE); break;
    case Idle::Busy: next = sequence(BUSY, DIM); break;
    case Idle::Ready: break;
    case Idle::Offline: next = sequence(OFFLINE, PURPLE); break;
    case Idle::NoReader: next = sequence(NO_READER, PURPLE); break;
    case Idle::Finding: next = sequence(FINDING, WHITE); break;
  }
  if (next.steps == idleNow.steps) return;
  idleNow = next;
  if (started && !playing.steps) restart(idleNow, false);
}

void play(Sound sound) {
  if (!started) return;
  switch (sound) {
    case Sound::Read: restart(sequence(READ, WHITE), true); break;
    case Sound::In: restart(sequence(IN, GREEN), true); break;
    case Sound::Out: restart(sequence(OUT, WHITE), true); break;
    case Sound::Refused: restart(sequence(REFUSED, RED), true); break;
    case Sound::Find: restart(sequence(FIND, WHITE), true); break;
  }
}

void tick() {
  if (!started || static_cast<int32_t>(millis() - stepEnds) < 0) return;
  at++;
  if (playing.steps) {
    if (at < playing.count) return apply(playing.steps[at]);
    playing = {nullptr, 0, 0};
    return restart(idleNow, false);
  }
  if (at >= idleNow.count) at = 0;
  apply(idleNow.steps[at]);
}

}  // namespace cue
