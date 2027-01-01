// Wrkbench tag reader with no screen: a plain ESP32 dev board and a PN532, for tagging spools in and out where a
// display is not needed (beside a machine, say).
//
// To Wrkbench it is a location display like any other: it pairs with a set-up code, polls the server, sends each
// tapped tag to the same route and updates its firmware the same way (net.cpp, shared with the display). What
// differs is what a person sees: the board's light, an optional buzzer and an optional coloured status light
// (cue.cpp) in place of the screen. The status light shows how the printer chosen as beside it is doing, and in
// yellow whether anything in the workspace is low on stock or overdue for maintenance.
//
// The PN532 is optional too: a board that has never found one is a status light and nothing else.
//
// With no screen there is nowhere to show a set-up network's password or to type a code, so it is set up over
// USB only: the web app's flasher sends one line of JSON (Settings, Displays, Flash a new display), at any time.
#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>

#include "../app/net.h"
#include "../app/reader.h"
#include "../app/store.h"
#include "cue.h"

#ifndef WB_VERSION
#define WB_VERSION "dev"
#endif

// New firmware starts on trial: the board goes back to the one before if it restarts before net.cpp confirms it
// (once Wrkbench has answered). The Arduino core confirms every start at once unless this says otherwise.
extern "C" bool verifyRollbackLater() { return true; }

namespace {

// The network task answers every tap it is given: done, refused, or dropped as too old (net::TAP_FRESH_MS). This
// is only for when it cannot answer at all, with the Wi-Fi down. A tap given up on here is never sent later.
constexpr uint32_t TAP_ANSWER_MS = 45000;
constexpr uint32_t FIND_STALE_MS = 60000;  // a lit spool is forgotten after a minute without the server
constexpr uint32_t READER_RETRY_MS = 5000; // how often a missing reader is looked for again

store::Settings settings;
bool hasReader = false;
bool readerSeen = false;  // a reader has been found since this board was set up (kept in flash)
bool running = false;   // set up, and the network task started
bool updating = false;
bool finding = false;   // someone is looking for a spool kept here
char findingId[wb::ID_LEN] = "";
bool tapWaiting = false;
uint32_t tapSentAt = 0;

/** The status light while the reader is ready: the colours the display gives its printer's dot. */
uint32_t printerColour(const wb::Overview &overview) {
  if (!overview.hasPrinter) return 0x181818;  // no printer chosen: a dim white, "ready"
  switch (overview.printer.tone) {
    case wb::Tone::Busy: return 0x0050FF;   // working
    case wb::Tone::Ok: return 0x00FF00;     // idle or finished
    case wb::Tone::Warn: return 0xFF6000;   // paused, or a warning
    case wb::Tone::Error: return 0xFF0000;  // stopped, or a fault
    case wb::Tone::Off: break;              // not reporting
  }
  return 0x181818;
}

/** A reader answered. Remembered, so if it does not answer another time that is a fault, not a board without one. */
void readerFound() {
  hasReader = true;
  reader::start();
  if (readerSeen) return;
  readerSeen = true;
  store::setReaderSeen(true);
}

/** Whether a Wi-Fi network is saved in the ESP32's own Wi-Fi settings, where set-up over USB puts it. */
bool wifiSaved() {
  WiFi.mode(WIFI_STA);
  wifi_config_t config;
  return esp_wifi_get_config(WIFI_IF_STA, &config) == ESP_OK && config.sta.ssid[0] != 0;
}

/**
 * Set-up over USB, sent by the web app right after it flashed the board: one line of JSON with the Wi-Fi, the
 * server and a set-up code (wb::parseUsbSetup). The board then restarts, joins the Wi-Fi and swaps the code for
 * its own key. Answers "WBSETUP OK" or "WBSETUP ERR <why>" on its own line, as the display does.
 */
void setUpOverUsb(const char *line, size_t len) {
  static wb::UsbSetup setup;
  const char *why = wb::parseUsbSetup(line, len, setup);
  if (why) {
    Serial.printf("\nWBSETUP ERR %s\n", why);
    return;
  }
  wb::copyText(settings.url, sizeof settings.url, setup.url);
  wb::copyText(settings.code, sizeof settings.code, setup.code);
  settings.insecure = setup.insecure;
  settings.token[0] = '\0';
  store::save(settings);
  store::setReaderSeen(false);  // set up again: it may be a plain status light from now on
  WiFi.persistent(true);
  WiFi.mode(WIFI_STA);
  WiFi.begin(setup.ssid, setup.password);
  memset(&setup, 0, sizeof setup);
  Serial.println("\nWBSETUP OK");
  Serial.flush();
  delay(800);
  ESP.restart();
}

/** A line starting with "{" is set-up; anything else typed over USB is ignored. */
void readUsb() {
  static char line[400];
  static size_t lineLen = 0;
  static bool inLine = false;
  while (Serial.available()) {
    const int key = Serial.read();
    if (inLine) {
      if (key == '\n' || key == '\r') {
        line[lineLen] = '\0';
        inLine = false;
        setUpOverUsb(line, lineLen);
      } else if (lineLen + 1 < sizeof line) {
        line[lineLen++] = static_cast<char>(key);
      } else {
        inLine = false;  // too long to be set-up: dropped
        Serial.println("\nWBSETUP ERR Too long");
      }
    } else if (key == '{') {
      inLine = true;
      lineLen = 0;
      line[lineLen++] = '{';
    }
  }
}

/** What the server did with a tapped tag, as a tune and a line over USB. */
void answerTap(const net::Result &result) {
  auto *tag = static_cast<wb::TagInfo *>(result.data);
  tapWaiting = false;
  if (!result.ok || !tag) {
    Serial.printf("Tap: %s\n", result.message[0] ? result.message : "could not look up that tag");
    cue::play(cue::Sound::Refused);
  } else if (!tag->known) {
    Serial.printf("Tap: Wrkbench does not know tag %s. %s\n", tag->uid, result.message);
    cue::play(cue::Sound::Refused);
  } else if (!result.message[0]) {
    // The server names what it did. Nothing named: changes are off for this reader, or it has no location.
    Serial.printf("Tap: %s. Nothing changed: give this reader a location and allow changes in Settings, Displays.\n", tag->item.name);
    cue::play(cue::Sound::Refused);
  } else {
    // After a tap the spool is either kept at this reader's own location (put away) or it is not (taken out).
    Serial.printf("Tap: %s. %s\n", tag->item.name, result.message);
    cue::play(tag->here ? cue::Sound::In : cue::Sound::Out);
  }
  free(tag);
}

void handle(net::Result &result) {
  switch (result.type) {
    case net::ResultType::Overview: {
      auto *overview = static_cast<wb::Overview *>(result.data);
      const bool lit = overview && overview->hasFind;
      if (lit && (!finding || strcmp(findingId, overview->find.id) != 0)) {
        Serial.printf("Someone is looking for %s, kept here\n", overview->find.name);
        if (!tapWaiting) cue::play(cue::Sound::Find);
      }
      finding = lit;
      wb::copyText(findingId, sizeof findingId, lit ? overview->find.id : "");
      updating = false;
      if (overview) cue::ready(printerColour(*overview), wb::workshopSignal(*overview));
      free(overview);
      break;
    }
    case net::ResultType::Tag:
      answerTap(result);
      break;
    case net::ResultType::Paired:
      Serial.printf("Set up as %s\n", result.message);
      cue::play(cue::Sound::In);
      break;
    case net::ResultType::PairFailed:
    case net::ResultType::Unauthorized:
      Serial.printf("Needs setting up again: %s. Use Flash a new display in Settings, Displays.\n", result.message);
      finding = false;
      tapWaiting = false;
      break;
    case net::ResultType::Updating:
      if (!updating) Serial.println("Updating firmware");
      updating = true;
      break;
    case net::ResultType::UpdateFailed:
      Serial.printf("Firmware update failed: %s\n", result.message);
      updating = false;
      break;
    case net::ResultType::Untagged:
    case net::ResultType::Sticker:
    case net::ResultType::Action:
      // Never asked for here; freed all the same.
      free(result.data);
      break;
  }
}

/** A tag was held to the reader: it is sent to the server, which tags the spool in or out. */
void sendTap(const char *uid, const char *blocks) {
  const net::Phase phase = net::status().phase;
  if ((phase != net::Phase::Online && phase != net::Phase::Offline) || WiFi.status() != WL_CONNECTED) {
    Serial.printf("Tap: %s, but the reader is not set up or not on Wi-Fi yet\n", uid);
    cue::play(cue::Sound::Refused);
    return;
  }
  static net::Command command;  // too big for the stack twice over
  command = net::Command{};
  command.type = net::CommandType::Tap;
  wb::copyText(command.arg, sizeof command.arg, uid);
  wb::copyText(command.blocks, sizeof command.blocks, blocks);
  net::send(command);
  tapWaiting = true;
  tapSentAt = millis();
  cue::play(cue::Sound::Read);
}

cue::Idle idleLight() {
  if (!running) return cue::Idle::NeedsSetup;
  if (updating || tapWaiting) return cue::Idle::Busy;
  const net::Status status = net::status();
  switch (status.phase) {
    case net::Phase::NeedCode: return cue::Idle::NeedsSetup;
    case net::Phase::Connecting:
    case net::Phase::Pairing: return cue::Idle::Busy;
    case net::Phase::Offline: return cue::Idle::Offline;
    case net::Phase::Online: break;
  }
  if (!hasReader && readerSeen) return cue::Idle::NoReader;
  return finding ? cue::Idle::Finding : cue::Idle::Ready;
}

}  // namespace

void setup() {
  Serial.begin(115200);
  Serial.printf("\nWrkbench tag reader %s\n", WB_VERSION);
  cue::begin();
  store::load(settings);
  readerSeen = store::readerSeen();
  if (reader::begin()) {
    readerFound();
  } else if (readerSeen) {
    Serial.println("The tag reader is not answering: check the PN532's wiring and that its switches are set to I2C.");
  } else {
    Serial.println("No tag reader found, so this is a status light only. If one is fitted, check the PN532's wiring and that its switches are set to I2C.");
  }

  if (settings.url[0] && wifiSaved()) {
    WiFi.setAutoReconnect(true);
    WiFi.begin();
    net::start(settings, hasReader);
    running = true;
  } else {
    Serial.println("Not set up yet. Set it up over USB: Settings, Displays, Flash a new display.");
  }
}

void loop() {
  cue::tick();
  readUsb();
  // A reader wired up (or fixed) after the board started is found without a restart, on a plain status light too.
  static uint32_t readerTriedAt = 0;
  if (!hasReader && millis() - readerTriedAt > READER_RETRY_MS) {
    readerTriedAt = millis();
    if (reader::begin()) {
      readerFound();
      net::setReader(true);
      Serial.println("Tag reader found");
    }
  }
  // Taps are always taken, so one made before set-up, or while another is being answered, is refused out loud
  // rather than kept for later.
  static char uid[24];
  static char blocks[wb::BAMBU_JSON_LEN];
  if (reader::take(uid, sizeof uid, blocks, sizeof blocks)) {
    if (!running) {
      Serial.printf("Tap: %s, but the reader is not set up yet\n", uid);
      cue::play(cue::Sound::Refused);
    } else if (!tapWaiting && !updating) {
      sendTap(uid, blocks);
    }
  }
  if (running) {
    net::Result result;
    while (net::receive(result)) handle(result);

    if (tapWaiting && millis() - tapSentAt > TAP_ANSWER_MS) {
      Serial.println("Tap: no answer from the server");
      tapWaiting = false;
      cue::play(cue::Sound::Refused);
    }
    if (finding) {
      const uint32_t lastOk = net::status().lastOkMs;
      if (millis() - lastOk > FIND_STALE_MS) finding = false;
    }
  }
  cue::idle(idleLight());
  delay(5);
}
