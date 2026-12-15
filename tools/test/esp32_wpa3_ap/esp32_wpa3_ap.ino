/* WPA3-only (PMF required) test access point for the W610, driven over USB at 115200.
 * Commands: list, saq (send SA Query), saqbad (SA Query whose answer cannot match: the test must
 * then fail), deauth, disassoc, forge deauth|disassoc uni|bc|prot (a forged frame from our own
 * address to our own station: unprotected, broadcast without a MIC, or marked protected with junk), reboot (clean restart), vanish (crash, no goodbye),
 * (vanish: after the crash no AP is started, only two forged deauths that nobody can vouch for are sent), ping N, bcast, mode wpa3|mixed|wpa2, rekey SECONDS, off, on. pass.h defines AP_PASS.
 * saq uses internals of ESP-IDF's libnet80211 (arduino-esp32 3.3.12, classic ESP32 only). */
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_mac.h>
#include <ping/ping_sock.h>
#include "pass.h"

extern "C" {
void *cnx_node_search(const uint8_t *mac);
void ap_try_sa_query_process(void *node);
int ieee80211_raw_frame_sanity_check(int32_t, int32_t, int32_t);
}
/* replaces the library's check, which refuses deauth and disassoc in raw frames */
int ieee80211_raw_frame_sanity_check(int32_t, int32_t, int32_t) { return 0; }
#define SAQ_COUNT(n) (*(volatile uint32_t *)((uint8_t *)(n) + 0x300))
#define SAQ_ID(n)    (*(volatile uint16_t *)((uint8_t *)(n) + 0x2fe))

/* the board under test, so ping and forge work before it has asked for anything again */
static uint8_t sta[6] = { 0x9c, 0xa5, 0x25, 0xd4, 0x80, 0xd1 };
static wifi_auth_mode_t mode = WIFI_AUTH_WPA3_PSK;
static int rekey;
static IPAddress staIp(192, 168, 4, 2);
static volatile int pingOk, pingLost, pingSlow, pingMax, pingDone;

static void say(const char *fmt, ...) {
  char b[160]; va_list a; va_start(a, fmt); vsnprintf(b, sizeof b, fmt, a); va_end(a);
  Serial.printf("[%lu] %s\n", millis(), b);
}

static void onEvent(arduino_event_id_t e, arduino_event_info_t i) {
  if (e == ARDUINO_EVENT_WIFI_AP_STACONNECTED) {
    memcpy(sta, i.wifi_ap_staconnected.mac, 6);
    say("CONNECTED %02x:%02x:%02x:%02x:%02x:%02x", sta[0], sta[1], sta[2], sta[3], sta[4], sta[5]);
  } else if (e == ARDUINO_EVENT_WIFI_AP_STADISCONNECTED) {
    say("DISCONNECTED reason %d", i.wifi_ap_stadisconnected.reason);
  } else if (e == ARDUINO_EVENT_WIFI_AP_STAIPASSIGNED) {
    staIp = IPAddress(i.wifi_ap_staipassigned.ip.addr);
    say("IP %s", staIp.toString().c_str());
  }
}

static void startAp() {
  WiFi.mode(WIFI_AP);
  WiFi.softAP("W610TEST", AP_PASS, 6, 0, 4, false, mode);
  wifi_config_t c;
  esp_wifi_get_config(WIFI_IF_AP, &c);
  c.ap.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
  c.ap.gtk_rekey_interval = rekey;
  esp_wifi_set_config(WIFI_IF_AP, &c);
  say("AP up, authmode %d pmf required %d rekey %d s", c.ap.authmode, c.ap.pmf_cfg.required, rekey);
}

static bool present() {
  wifi_sta_list_t l;
  esp_wifi_ap_get_sta_list(&l);
  for (int i = 0; i < l.num; i++) if (!memcmp(l.sta[i].mac, sta, 6)) return true;
  return false;
}

static void saQuery(bool bad) {
  if (!present()) { say("SAQ no station"); return; }
  void *n = cnx_node_search(sta);
  if (!n) { say("SAQ no node"); return; }
  ap_try_sa_query_process(n);
  uint32_t sent = SAQ_COUNT(n), seen = 0;
  /* bad: every retry carries a new ID, so spoil the expected one after each send */
  for (uint32_t t = millis(); millis() - t < 3000; delay(1))
    if (bad && present() && SAQ_COUNT(n) != seen) { seen = SAQ_COUNT(n); delay(1); SAQ_ID(n) = SAQ_ID(n) ^ 0x5555; sent = seen; }
  bool there = present();
  uint32_t after = there ? SAQ_COUNT(n) : 0;
  say("SAQ %s: sent %lu pending after 3 s %lu station %s -> %s", bad ? "bad-id" : "real",
      sent, after, there ? "present" : "removed", there && !after ? "ANSWERED" : "NOT ANSWERED");
}

static RTC_NOINIT_ATTR uint32_t vanish;

static void forge(const String &s, wifi_interface_t via = WIFI_IF_AP) {
  uint8_t f[44] = { 0 }, me[6];
  int n = 26;
  esp_read_mac(me, ESP_MAC_WIFI_SOFTAP);
  f[0] = s.indexOf("disassoc") >= 0 ? 0xa0 : 0xc0;
  if (s.endsWith("bc")) memset(f + 4, 0xff, 6); else memcpy(f + 4, sta, 6);
  memcpy(f + 10, me, 6);
  memcpy(f + 16, me, 6);
  f[24] = 7;
  if (s.endsWith("prot")) { f[1] = 0x40; esp_fill_random(f + 24, 18); n = 42; }
  int err = esp_wifi_80211_tx(via, f, n, true);
  say("%s: %d", s.c_str(), err);
}

static void onPing(esp_ping_handle_t h, void *) {
  uint32_t ms; esp_ping_get_profile(h, ESP_PING_PROF_TIMEGAP, &ms, sizeof ms);
  pingOk++; if (ms > 60) pingSlow++; if ((int)ms > pingMax) pingMax = ms;
}
static void onLost(esp_ping_handle_t, void *) { pingLost++; }
static void onEnd(esp_ping_handle_t, void *) { pingDone = 1; }

static void ping(int count) {
  esp_ping_config_t c = ESP_PING_DEFAULT_CONFIG();
  c.target_addr.type = IPADDR_TYPE_V4;
  c.target_addr.u_addr.ip4.addr = (uint32_t)staIp;
  c.count = count; c.interval_ms = 100;
  esp_ping_callbacks_t cb = { NULL, onPing, onLost, onEnd };
  esp_ping_handle_t h;
  pingOk = pingLost = pingSlow = pingMax = pingDone = 0;
  if (esp_ping_new_session(&c, &cb, &h) != ESP_OK) { say("PING failed to start"); return; }
  esp_ping_start(h);
  while (!pingDone) delay(50);
  esp_ping_delete_session(h);
  say("PING %d: %d replies, %d lost, %d over 60 ms, max %d ms", count, pingOk, pingLost, pingSlow, pingMax);
}

/* USR discovery: the module answers this UDP broadcast, so a reply shows it can decrypt group traffic. */
static void bcast() {
  NetworkUDP u;
  u.begin(48899);
  int got = 0;
  for (int i = 0; i < 5; i++) {
    u.beginPacket(IPAddress(192, 168, 4, 255), 48899); u.print("www.usr.cn"); u.endPacket();
    for (uint32_t t = millis(); millis() - t < 500; delay(5))
      if (u.parsePacket()) { if (u.remoteIP() == staIp) got++; u.clear(); break; }
  }
  u.stop();
  say("BCAST 5 sent %d answered", got);
}

void setup() {
  Serial.begin(115200);
  WiFi.onEvent(onEvent);
  if (vanish == 0x76616e69) {
    vanish = 0;
    WiFi.mode(WIFI_STA);
    esp_wifi_set_channel(6, WIFI_SECOND_CHAN_NONE);
    delay(300);
    forge("forge deauth uni", WIFI_IF_STA);
    delay(2500);
    forge("forge deauth uni", WIFI_IF_STA);
    return;
  }
  startAp();
}

void loop() {
  if (!Serial.available()) { delay(10); return; }
  String s = Serial.readStringUntil('\n'); s.trim();
  uint16_t aid = 0;
  esp_wifi_ap_get_sta_aid(sta, &aid);
  if (s == "saq") saQuery(false);
  else if (s == "saqbad") saQuery(true);
  else if (s == "deauth" || s == "disassoc") say("%s aid %d: %d", s.c_str(), aid, esp_wifi_deauth_sta(aid));
  else if (s.startsWith("forge ")) forge(s);
  else if (s == "vanish") { vanish = 0x76616e69; abort(); }   /* a crash, not a clean shutdown */
  else if (s == "reboot") ESP.restart();   /* clean restart: stations get a protected goodbye first */
  else if (s.startsWith("ping ")) ping(s.substring(5).toInt());
  else if (s == "off") { WiFi.softAPdisconnect(true); say("AP off"); }
  else if (s == "on") startAp();
  else if (s == "bcast") bcast();
  else if (s.startsWith("mode ")) {
    mode = s.endsWith("mixed") ? WIFI_AUTH_WPA2_WPA3_PSK : s.endsWith("wpa2") ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_WPA3_PSK;
    WiFi.softAPdisconnect(true); delay(1000); startAp();
  } else if (s.startsWith("rekey ")) { rekey = s.substring(6).toInt(); WiFi.softAPdisconnect(true); delay(1000); startAp(); }
  else if (s == "list") say("station %s ip %s", present() ? "present" : "none", staIp.toString().c_str());
}
