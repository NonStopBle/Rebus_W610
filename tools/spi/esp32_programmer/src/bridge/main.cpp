#include <Arduino.h>
// USB <-> router console. Router TX -> GPIO16, router RX -> GPIO17, GND -> GND.
void setup() {
  Serial.begin(57600);
  Serial2.begin(57600, SERIAL_8N1, 16, 17);
}
void loop() {
  while (Serial.available())  Serial2.write(Serial.read());
  while (Serial2.available()) Serial.write(Serial2.read());
}
