cd /home/thinkpad/proj/Intern/USR/reverse/tools/device && python3 upload.py /home/thinkpad/proj/Intern/USR/reverse/build/proof/p_upload_pad.img 2>&1 | tee /home/thinkpad/proj/Intern/USR/reverse/logs/flash_proofpad.log
echo EXIT=${PIPESTATUS[0]} | tee -a /home/thinkpad/proj/Intern/USR/reverse/logs/flash_proofpad.log
sleep 86400
