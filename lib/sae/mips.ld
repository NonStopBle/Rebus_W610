SECTIONS {
  . = 0x80000000;
  .text : { KEEP(*(.keep)) *(.text*) *(.rodata*) *(.data*) *(.sdata*) }
  .bss : { *(.bss*) *(.sbss*) }
  /DISCARD/ : { *(.reginfo) *(.MIPS.abiflags) *(.pdr) *(.mdebug*) *(.gnu.attributes) *(.comment) }
}
