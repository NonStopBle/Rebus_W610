#!/bin/bash
# WPA3 regression on the ESP32 test access point. usage: esp_suite.sh WORKDIR [quick]
# Needs: esp_console.py running on WORKDIR, board pointed at SSID W610TEST with mode WPA3SAE
# (tools/device/set_sta.py then set_mode.py), tools/test/watch.py optional. Takes about 40 minutes.
WORK=$(realpath "$1"); . "$(dirname "$0")/esp_lib.sh"
N=${N:-20}; [ "$2" = quick ] && N=3
echo "### A: $N board restarts over the wired port (AP: WPA3)"
esp "mode wpa3"; w 40
for i in $(seq "$N"); do
  n=$(conn); board_restart; t0=$SECONDS
  if wait_conn "$n" 120; then echo "restart $i: joined after $((SECONDS - t0)) s"; else echo "restart $i: NOT JOINED in 120 s"; fi
  w 12
done
echo "ping after restarts (replies lost): $(pingok 20)"
echo "### B: SA Query from the AP (real, then with a wrong id, which must remove the board)"
esp saq; w 6; grep SAQ "$WORK/esp.log" | tail -1
n=$(conn); esp saqbad; w 8; grep SAQ "$WORK/esp.log" | tail -1
wait_conn "$n" 90 && echo "rejoined after bad SA Query" || echo "NOT rejoined"; w 12
echo "### C: forged frames (the board must stay)"
for k in "deauth uni" "disassoc uni" "deauth bc" "disassoc bc" "deauth prot" "disassoc prot"; do
  esp "forge $k"; w 5; esp "forge $k"; w 10
  echo "forge $k twice, ping (replies lost): $(pingok 5)"
done
echo "### D: AP crash, then forged deauths nobody can answer (the board must obey and rejoin)"
for i in 1 2 3; do
  n=$(conn); esp vanish; w 14; esp on; wait_conn "$n" 90 && echo "vanish $i: rejoined" || echo "vanish $i: NOT rejoined"; w 15
done
echo "ping (replies lost): $(pingok 20)"
echo "### E: mixed AP, then group key renewal every 20 s"
esp "mode mixed"; w 45; echo "mixed ping (replies lost): $(pingok 10)"
esp "rekey 20"; w 45; esp bcast; w 8; grep BCAST "$WORK/esp.log" | tail -1
esp "rekey 0"; w 45
echo "### F: $N times WPA3 AP -> WPA2-only AP while the board is set to WPA3 (it must rejoin by itself, no restart)"
for i in $(seq "$N"); do
  esp "mode wpa3"; w 35
  n=$(conn); esp "mode wpa2"; t0=$SECONDS
  if wait_conn "$n" 150; then echo "switch $i: rejoined after $((SECONDS - t0)) s"; else echo "switch $i: NOT REJOINED"; fi
  curl -sf -m4 -o /dev/null -u admin:admin http://192.168.2.100/EN/sta_config.html || echo "   (wired web not answering: the board restarted or hung)"
  w 15
done
echo "### done"
