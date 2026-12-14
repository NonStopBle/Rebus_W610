#include <Arduino.h>
#include <SPI.h>
#define PIN_SCK  18
#define PIN_MISO 19
#define PIN_MOSI 23
#define PIN_CS   5
#define BAUD     921600

uint32_t spiFreq = 4000000;
uint8_t buf[512];

uint8_t rd() { while (!Serial.available()); return Serial.read(); }
uint32_t rd24() { uint32_t v = rd(); v |= rd() << 8; v |= (uint32_t)rd() << 16; return v; }

void setup() {
  Serial.setRxBufferSize(8192);
  Serial.begin(BAUD);
  pinMode(PIN_CS, OUTPUT); digitalWrite(PIN_CS, HIGH);
  SPI.begin(PIN_SCK, PIN_MISO, PIN_MOSI, -1);
}

void loop() {
  uint8_t c = rd();
  switch (c) {
    case 0x00: Serial.write(0x06); break;                                   // NOP
    case 0x01: Serial.write(0x06); Serial.write(1); Serial.write((uint8_t)0); break; // iface v1
    case 0x02: { uint8_t m[32] = {0}; m[0] = 0x3F; m[2] = 0x3D;             // cmd map
                 Serial.write(0x06); Serial.write(m, 32); } break;
    case 0x03: { char n[16] = "esp32-serprog";
                 Serial.write(0x06); Serial.write((uint8_t*)n, 16); } break;
    case 0x04: Serial.write(0x06); Serial.write(0xFF); Serial.write(0xFF); break; // serbuf
    case 0x05: Serial.write(0x06); Serial.write(0x08); break;               // bus = SPI
    case 0x10: Serial.write(0x15); Serial.write(0x06); break;               // SYNCNOP
    case 0x12: rd(); Serial.write(0x06); break;                             // set bustype
    case 0x13: {                                                            // SPI op
      uint32_t slen = rd24(), rlen = rd24();
      SPI.beginTransaction(SPISettings(spiFreq, MSBFIRST, SPI_MODE0));
      digitalWrite(PIN_CS, LOW);
      while (slen--) SPI.transfer(rd());
      Serial.write(0x06);
      while (rlen) {
        uint32_t n = rlen > sizeof(buf) ? sizeof(buf) : rlen;
        for (uint32_t i = 0; i < n; i++) buf[i] = SPI.transfer(0);
        Serial.write(buf, n); rlen -= n;
      }
      digitalWrite(PIN_CS, HIGH);
      SPI.endTransaction();
    } break;
    case 0x14: {                                                            // set freq
      uint32_t f = rd24();
      f |= (uint32_t)rd() << 24;
      if (!f) { Serial.write(0x15); break; }
      spiFreq = f > 20000000 ? 20000000 : f;
      Serial.write(0x06); Serial.write((uint8_t*)&spiFreq, 4);
    } break;
    case 0x15: rd(); Serial.write(0x06); break;                             // pin state
    default: Serial.write(0x15);
  }
}
