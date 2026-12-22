ENTRY(modbus_run)
/* Image task 7: one link, two places.
   FLASH 0x9c114000 (18432 bytes before the SAE block): entry words, far jumps, web page handlers (uipage.c, jobs_up.c)
     and all constant tables (.rodata of every file).
   RAM   0x802cd700 (the RAM area above the stock BSS, ram.bin, see patch_join.py): code that runs often (modbus.c engine,
     udpsock.c / udpacl.c / conmon.c / disc.c socket hooks, cm_dispatch, libgcc), header from ram.c first.
   Everything is compiled with -mlong-calls, so calls between the two places use jalr. Keep RAM_BASE/RAM_RES equal to
   patch_join.py and mkupload_join.py. */
MEMORY {
  FLASH (rx)  : ORIGIN = 0x9c114000, LENGTH = 0x4800
  RAM   (rwx) : ORIGIN = 0x802cd700, LENGTH = 0x20000
}
SECTIONS {
  /* word 0 is the magic the poll thread checks, word 1 the jump to modbus_run, word 3 the jump to cm_dispatch */
  .text : { LONG(0x4d425553) KEEP(*(.entry0)) KEEP(*(.entry1)) KEEP(*(.far)) *mb_uipage.o(.text*) *mb_jobs_up.o(.text*) *(.rodata*) } > FLASH
  .ram  : { KEEP(*(.ramhead)) *(.text*) } > RAM
  .data : { *(.data*) *(.sdata*) *(.bss*) *(.sbss*) *(COMMON) } > RAM
  /DISCARD/ : { *(.reginfo) *(.MIPS.abiflags) *(.pdr) *(.mdebug*) *(.gnu.attributes) *(.comment) }
}
ASSERT(SIZEOF(.text) <= 0x4800, "modbus block does not fit in 18432 bytes")
ASSERT(SIZEOF(.data) == 0, "no writable globals allowed")
ASSERT(ram_head == 0x802cd700, "RAM header must sit at RAM_BASE")
