# W610 firmware analysis (step 1, offline, from backup_good.bin)

uImage at flash 0x50000; body = 9280-byte loader + LZMA firmware (fw.raw, 2352640 bytes).
Extract: `python3 -I x.py <dir>` -> fw.raw and pages/. xref.py / d.py are run from the dir holding fw.raw.
MIPS32 little-endian, eCos. Runtime VA = file offset + 0x80000400. gp = 0x802469f0.

| Item | Address | Confidence |
|---|---|---|
| cyg_thread_create (pri,entry,data,name,stack,size,&handle,&thread) | 0x8019f5c4 | high (string args) |
| cyg_thread_resume | 0x8019f500 | medium |
| cyg_io_lookup | 0x8019d8c4 | high |
| cyg_io_write (h,buf,&len) | 0x8019d9f0 | medium (devtab slot 0) |
| cyg_io_read (h,buf,&len) | 0x8019da2c | medium |
| cyg_io_set_config | 0x8019db3c | high |
| data UART handle (word) | 0x8023eb10 | high |
| serial open/config | near 0x80017280-0x800173f4 | high |
| app serial write wrapper (args not decoded) | 0x80016b4c | low-medium |
| debug printf (likely) | 0x80065d58 | medium |
| thread startup block | 0x8001e1b0-0x8001e600 | high |

Open: BSS end / heap start; where to put new code (cannot append after 0x8023ea00: BSS).
Candidate: overwrite a feature not needed (FTP upgrade / remote monitor threads); not yet verified unused.
Compressed image 824 KB of 1 MB region.

## Web firmware upload (static analysis only, untested)
- update_firmware.html handler 0x80012f98: field "files", length < 0xce000, then 0x80008e9c(1, buf, len).
- Checks: word at image offset 64 is j/beq (0x80006610); image[136:156] equals ID at 0x80216260
  (flag 0x8021625c = 1); checksum only if header byte 12 bits 3-5 = 1, so none for a normal uImage.
- No header/data CRC or signature check seen before writing. Erase 0x80070704, write 0x80070e08.
- U-Boot upload handler is 0x80012ea0 - never use it.
