#!/bin/bash
# Join RzLabs, find the W610 by MAC, test it, always return to $HOME_WIFI (default RzLabs).
HOME_WIFI=${HOME_WIFI:-RzLabs}
trap 'nmcli con up "$HOME_WIFI"; date +%T' EXIT
date +%T
timeout 60 nmcli dev wifi connect RzLabs || exit 1
net=$(ip -4 -o a show wlp0s20f3 | awk '{print $4}'); echo "laptop $net"; pre=${net%.*}
for i in $(seq 1 254); do ping -c1 -W1 -I wlp0s20f3 $pre.$i >/dev/null 2>&1 & done; wait
sleep 3; ping -c5 -I wlp0s20f3 $pre.139 | tail -3
ip neigh show dev wlp0s20f3
ip=$(ip neigh show dev wlp0s20f3 | grep -i "${W610_MAC:?set W610_MAC to the board MAC address}" | awk '{print $1}' | grep "^$pre" | head -1)
echo "board ${ip:-not found}"
[ -n "$ip" ] || exit 1
ping -c20 -I wlp0s20f3 $ip | tail -4
curl -s -m 10 --interface wlp0s20f3 -u admin:admin -o /dev/null -w 'web %{http_code} %{size_download} bytes\n' http://$ip/EN/sta_config.html
timeout 3 bash -c "</dev/tcp/$ip/8899" && echo 'tcp 8899 open'
