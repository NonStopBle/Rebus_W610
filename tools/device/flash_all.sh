# usage: flash_all.sh [IMAGE]   (default: build/upload_join.img)
set -e
img=$(realpath "${1:-$(dirname "$0")/../../build/upload_join.img}")
cd "$(dirname "$0")"
python3 set_mode.py WPA2PSK
python3 upload.py "$img"
python3 -c "import time; time.sleep(120)"
curl -sf -m 8 -o /dev/null -u admin:admin http://192.168.2.100/EN/sta_config.html && echo "up after 2 min"
python3 set_ba.py 0 0
python3 set_mode.py WPA3SAE
