# Helpers for scripts that drive the ESP32 test access point. source this file after setting WORK
# (the directory esp_console.py was started with). The PC never joins the ESP32's network:
# every check is done by the ESP32 (ping, CONNECTED events) or over the wired port to the board.
w() { read -t "$1" <> <(:); }                       # sleep without the sleep command
esp() { echo "$1" > "$WORK/esp.fifo"; }             # send one command
conn() { grep -c ' CONNECTED' "$WORK/esp.log"; }    # how many times the board has joined so far
wait_conn() {                                       # wait_conn COUNT_BEFORE SECONDS -> 0 if it joined again
  local t0=$SECONDS
  while [ "$(conn)" -le "$1" ] && [ $((SECONDS - t0)) -lt "$2" ]; do w 1; done
  [ "$(conn)" -gt "$1" ]
}
pingok() { esp "ping $1"; w $(($1 / 10 + 4)); grep ' PING ' "$WORK/esp.log" | tail -1 | grep -oP ': \K\d+ replies, \d+ lost'; }
board_restart() {                                   # restart over the wired port (192.168.2.100)
  curl -sf -m5 -o /dev/null -u admin:admin -d CMD=SYS_CONF -d GO=management.htm -d CCMD=0 http://192.168.2.100/EN/restart.html
}
