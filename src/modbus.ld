ENTRY(modbus_run)
SECTIONS {
  . = 0x9c115800;
  /* word 0 is the magic the poll thread checks, word 1 the jump to modbus_run */
  .text : { LONG(0x4d425553) KEEP(*(.entry0)) KEEP(*(.entry1)) *(.text*) *(.rodata*) }
  .data : { *(.data*) *(.sdata*) *(.bss*) *(.sbss*) *(COMMON) }
  /DISCARD/ : { *(.reginfo) *(.MIPS.abiflags) *(.pdr) *(.mdebug*) *(.gnu.attributes) *(.comment) }
}
ASSERT(SIZEOF(.text) <= 0x3000, "modbus block does not fit in 12288 bytes")
ASSERT(SIZEOF(.data) == 0, "no writable globals allowed")
