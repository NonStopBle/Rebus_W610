L=/home/thinkpad/proj/Intern/USR/reverse/logs/powercycle_task7.log
echo "$(date +%T) waiting for board to go down (power off now)" | tee $L
while ping -c1 -W1 192.168.2.100 >/dev/null; do sleep 0.5; done
echo "$(date +%T) down" | tee -a $L
until ping -c1 -W1 192.168.2.100 >/dev/null; do sleep 0.5; done
echo "$(date +%T) ping back" | tee -a $L
sleep 15
ping -c5 192.168.2.100 | tail -2 | tee -a $L
python3 /home/thinkpad/proj/Intern/USR/reverse/logs/checkTask7.py 2>&1 | head -3 | tee -a $L
for i in 1 2; do curl -s -m5 -u admin:admin http://192.168.2.100/EN/vals.html | grep "^U"; sleep 5; done | tee -a $L
curl -s -u admin:admin -o /dev/null -w 'usr.html %{http_code}\n' -m10 http://192.168.2.100/EN/usr.html | tee -a $L
echo "$(date +%T) done" | tee -a $L
sleep 86400
