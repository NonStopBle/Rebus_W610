#!/bin/bash
S=$(dirname "$0"); IF=wlp0s20f3
trap 'nmcli con up RzLabs >/dev/null; echo "back on: $(nmcli -t -f NAME con show --active | head -1)"' EXIT
timeout 60 nmcli dev wifi connect SAT || exit 1
sleep 3
gw=$(ip -4 route show default dev $IF | awk '{print $3}' | head -1); pre=${gw%.*}
for i in $(seq 1 254); do ping -c1 -W1 -I $IF $pre.$i >/dev/null 2>&1 & done; wait
board=$(ip neigh show dev $IF | grep -i "${W610_MAC:?set W610_MAC to the board MAC address}" | grep "^$pre\." | awk '{print $1}' | head -1)
echo "phone $gw board ${board:-not found}; $(iw dev $IF get power_save)"
[ -n "$board" ] || exit 1
for run in 1 2 3; do for t in board:$board phone:$gw; do
  ping -D -i 0.02 -w 30 -I $IF ${t#*:} > $S/${t%:*}$run.log
done; done
