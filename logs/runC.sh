cd /home/thinkpad/proj/Intern/USR/reverse/tools/device && python3 upload.py /home/thinkpad/proj/Intern/USR/reverse/build/upload_join.img 2>&1 | tee /home/thinkpad/proj/Intern/USR/reverse/logs/flash_buildC2.log
echo EXIT=${PIPESTATUS[0]} | tee -a /home/thinkpad/proj/Intern/USR/reverse/logs/flash_buildC2.log
sleep 86400
