cd /home/thinkpad/proj/Intern/USR/reverse/tools/device && python3 upload.py /home/thinkpad/proj/Intern/USR/reverse/firmware/rebus_wifi_patch.img 2>&1 | tee /home/thinkpad/proj/Intern/USR/reverse/logs/flash_control.log
echo EXIT=${PIPESTATUS[0]} | tee -a /home/thinkpad/proj/Intern/USR/reverse/logs/flash_control.log
sleep 86400
