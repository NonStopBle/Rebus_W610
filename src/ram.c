/* RAM code area (image tasks 6, 7). Header first (modbus.ld puts .ramhead at RAM_BASE), so the boot test can check with telnet
   `reg r 802CD700` that the area was unpacked and survived start-up (the BSS clear and the heap). */
#define RAM_MAGIC 0x314d4152u              /* "RAM1" */
__attribute__((section(".ramhead"), used))
const unsigned ram_head[4] = { RAM_MAGIC, 0x802cd700, 0x20000, 0x802ed700 };   /* magic, base, size, heap base */
