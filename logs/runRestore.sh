cd /home/thinkpad/proj/Intern/USR/reverse/tools/spi && python3 restore.py --fast 2>&1 | tee /home/thinkpad/proj/Intern/USR/reverse/logs/restore_buildA.log
echo EXIT=${PIPESTATUS[0]} | tee -a /home/thinkpad/proj/Intern/USR/reverse/logs/restore_buildA.log
sleep 86400
