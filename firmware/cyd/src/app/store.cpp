#include "store.h"

#include <Preferences.h>
#include <WiFi.h>
#include <string.h>

#include "wb_core.h"

namespace store {

static Preferences prefs;

void load(Settings &out) {
  memset(&out, 0, sizeof out);
  prefs.begin("wb", true);
  prefs.getString("url", out.url, sizeof out.url);
  prefs.getString("token", out.token, sizeof out.token);
  prefs.getString("code", out.code, sizeof out.code);
  out.insecure = prefs.getBool("insecure", false);
  prefs.end();
}

void save(const Settings &settings) {
  prefs.begin("wb", false);
  prefs.putString("url", settings.url);
  prefs.putString("token", settings.token);
  prefs.putString("code", settings.code);
  prefs.putBool("insecure", settings.insecure);
  prefs.end();
}

void clearToken() {
  prefs.begin("wb", false);
  prefs.remove("token");
  prefs.end();
}

// These use a Preferences of their own: the network task may be saving its settings through `prefs` meanwhile.
bool readerSeen() {
  Preferences own;
  own.begin("wb", true);
  const bool seen = own.getBool("reader", false);
  own.end();
  return seen;
}

void setReaderSeen(bool seen) {
  Preferences own;
  own.begin("wb", false);
  own.putBool("reader", seen);
  own.end();
}

void wipe() {
  prefs.begin("wb", false);
  prefs.clear();
  prefs.end();
  WiFi.disconnect(true, true);  // also erases the saved network
}

}  // namespace store
