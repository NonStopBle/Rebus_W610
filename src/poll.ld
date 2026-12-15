ENTRY(poll_thread)
SECTIONS {
  . = 0x8001a00c;
  .text 0x8001a00c : SUBALIGN(4) { *(.entry) *(.text*) *(.rodata*) }
  .rxbuf 0x8001a3d8 : { *(.rxbuf) }
  .slot 0x8001a46c : { *(.slot) }
  .data : { *(.data*) *(.sdata*) *(.bss*) *(.sbss*) *(COMMON) }
  /DISCARD/ : { *(.MIPS.abiflags) *(.reginfo) *(.pdr) *(.comment) *(.gnu.attributes) }
}
ASSERT(SIZEOF(.text) <= 1120, "code does not fit in the old heartbeat function")
ASSERT(0x8001a00c + SIZEOF(.text) <= 0x8001a3d8, "code runs into the serial ring")
ASSERT(rxb == 0x8001a3d8, "ring address")
ASSERT(SIZEOF(.data) == 0, "no writable globals allowed")
ASSERT(poll_thread == 0x8001a00c, "entry must sit at the old function start")
