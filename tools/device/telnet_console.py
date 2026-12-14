#!/usr/bin/env python3
"""Simple telnet console for the W610, for when a terminal's keyboard
(arrows/ctrl/enter) doesn't reach the real telnet client.

Run it, then at each "> " prompt just type a line and press Enter in
*this* program's own input (plain line input, no arrow/ctrl keys needed)
Type the username, then the password, then commands like "help".
Type exit or quit to close.

You enter the username and password yourself when the script asks for
them; nothing is hard-coded here.
"""
import socket
import select
import sys

HOST = "192.168.2.100"
PORT = 23


IAC = 0xFF
DONT = 0xFE
WONT = 0xFC


def strip_telnet_negotiation(data: bytes, sock: socket.socket) -> bytes:
    """Drop IAC option-negotiation sequences, refusing every option
    (DONT/WONT) so the device stops offering them; return the plain text."""
    out = bytearray()
    i = 0
    while i < len(data):
        b = data[i]
        if b == IAC and i + 1 < len(data):
            cmd = data[i + 1]
            if cmd in (0xFB, 0xFD) and i + 2 < len(data):  # WILL / DO
                opt = data[i + 2]
                reply = DONT if cmd == 0xFB else WONT
                try:
                    sock.sendall(bytes([IAC, reply, opt]))
                except OSError:
                    pass
                i += 3
                continue
            elif cmd in (0xFB, 0xFC, 0xFD, 0xFE) :
                i += 2  # truncated option at end of buffer; drop IAC+cmd
                continue
            else:
                i += 2
                continue
        out.append(b)
        i += 1
    return bytes(out)


def main():
    sock = socket.create_connection((HOST, PORT), timeout=10)
    sock.setblocking(False)
    print(f"Connected to {HOST}:{PORT}. Type lines below; Ctrl+D or 'exit' to quit.\n")

    try:
        while True:
            # Drain and print anything the device has sent.
            try:
                while True:
                    r, _, _ = select.select([sock], [], [], 0.5)
                    if not r:
                        break
                    data = sock.recv(4096)
                    if not data:
                        print("\n[connection closed by device]")
                        return
                    sock.setblocking(True)
                    text = strip_telnet_negotiation(data, sock)
                    sock.setblocking(False)
                    sys.stdout.write(text.decode("ascii", "replace"))
                    sys.stdout.flush()
            except BlockingIOError:
                pass

            try:
                line = input()
            except EOFError:
                break

            if line.strip().lower() in ("exit", "quit"):
                break

            sock.setblocking(True)
            sock.sendall(line.encode("ascii", "replace") + b"\r\n")
            sock.setblocking(False)
    finally:
        sock.close()
        print("\n[closed]")


if __name__ == "__main__":
    main()
