"""Every 10 s: count Modbus polls and www.usr.cn heartbeats on the data UART; log each heartbeat."""
import serial, time
s = serial.Serial('/dev/ttyUSB0', 57600, timeout=0.05)
def say(m): print(time.strftime('%H:%M:%S'), m, flush=True)
tail, polls, beats, other, t = b'', 0, 0, 0, time.time()
say('listening')
while True:
    d = s.read(256)
    if d:
        b = tail + d
        k = b.count(b'www.usr.cn')
        if k: say(f'heartbeat x{k}'); beats += k
        polls += b.count(b'\x01\x03') - tail.count(b'\x01\x03')
        other += len(d)
        tail = b[-9:]
        if k: tail = b[b.rfind(b'www.usr.cn') + 10:][-9:]
    if time.time() - t >= 10: say(f'10 s: {polls} polls, {beats} heartbeats, {other} bytes'); polls = beats = other = 0; t = time.time()
