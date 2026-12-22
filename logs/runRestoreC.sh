cd /home/thinkpad/proj/Intern/USR/reverse/tools/spi && python3 restore.py 2>&1 | tee /home/thinkpad/proj/Intern/USR/reverse/logs/restore_buildC.log
echo EXIT=${PIPESTATUS[0]} | tee -a /home/thinkpad/proj/Intern/USR/reverse/logs/restore_buildC.log
sleep 86400
