SECTIONS {
  . = 0x9c118800;
  /* writable-type data is kept in the image as zeros: uECC reads g_rng_function (never written, must be 0) */
  .text : { LONG(0x58495033) KEEP(*(.entry0)) KEEP(*(.entry1)) KEEP(*(.entry2)) KEEP(*(.entry3)) KEEP(*(.entry4)) KEEP(*(.entry5)) KEEP(*(.entry6)) KEEP(*(.entry7)) KEEP(*(.entry8)) KEEP(*(.entry9)) *(.text*) *(.rodata*) *(.data*) *(.sdata*) *(.bss*) *(.sbss*) *(COMMON) }
  /DISCARD/ : { *(.reginfo) *(.MIPS.abiflags) *(.pdr) *(.mdebug*) *(.gnu.attributes) *(.comment) }
}
