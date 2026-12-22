.set noreorder
.section .entry0,"ax"
j mb_far
nop
.section .entry1,"ax"
j cm_far
nop

/* Image task 7: modbus_run and cm_dispatch run from the RAM area (0x802cd7xx, see modbus.ld). j cannot reach
 * 0x80.. from 0x9c.., so the entry words jump here first. t9 is free on both paths (cm_dispatch overwrites it first;
 * modbus_run is a normal call), a0-a3, t8 and ra are kept. */
.section .far,"ax"
mb_far:
    lui   $t9, %hi(modbus_run)
    addiu $t9, $t9, %lo(modbus_run)
    jr    $t9
    nop
cm_far:
    lui   $t9, %hi(cm_dispatch)
    addiu $t9, $t9, %lo(cm_dispatch)
    jr    $t9
    nop

/* Connection Monitor hooks (conmon.c). RAM stub_disc is entered with t8 = 0xC4C0xxxx: "lui t8,0xC4C0|id" is the second instruction of each hooked stock function,
 * and the first one is "j stub_disc". Any other t8 is the Socket B recv hook: on to disc_recv. For a hooked function the two displaced instructions run
 * in cm_tramps (32 bytes per function), which then jump to the third instruction of the stock function; its return lands here, and cm_hook counts. */
.text
.set noat
.globl cm_dispatch
cm_dispatch:
    lui   $t9, 0x8002                 /* Socket A UDP server (udpsock.c): the two hooked "jal" calls are told apart by the return address */
    ori   $t9, $t9, 0x01c0            /* after the jal recvfrom at 0x800201b8 */
    beq   $ra, $t9, udp_recv
    nop
    lui   $t9, 0x8001
    ori   $t9, $t9, 0x77fc            /* after the jal sendto at 0x800177f4 */
    beq   $ra, $t9, udp_send
    nop
    srl   $t9, $t8, 16
    xori  $t9, $t9, 0xc4c0
    addiu $at, $t9, -1
    sltiu $at, $at, 6
    beqz  $at, 1f
    nop
    addiu $sp, $sp, -32
    sw    $ra, 28($sp)
    sw    $a0, 24($sp)
    sw    $a1, 20($sp)
    sw    $t9, 16($sp)
    sll   $t8, $t9, 5
    lui   $t9, %hi(cm_tramps - 32)
    addiu $t9, $t9, %lo(cm_tramps - 32)
    addu  $t9, $t9, $t8
    jalr  $t9
    nop
    sw    $v0, 12($sp)
    move  $a2, $v0
    lw    $a0, 16($sp)
    lw    $a1, 24($sp)
    jal   cm_hook
    lw    $a3, 20($sp)
    lw    $v0, 12($sp)
    lw    $ra, 28($sp)
    jr    $ra
    addiu $sp, $sp, 32
1:  j     disc_recv
    nop
.macro TRAMP w0, w1, to
    .word \w0, \w1
    lui   $t9, (\to >> 16)
    ori   $t9, $t9, (\to & 0xffff)
    jr    $t9
    nop
    nop
    nop
.endm
.balign 32
cm_tramps:
    TRAMP 0x27bdfff8, 0x00003821, 0x8001750c     /* 1 m2m_net_read:  addiu sp,sp,-8 ; move a3,zero */
    TRAMP 0x27bdffe8, 0xafb20010, 0x80017568     /* 2 m2m_net_write: addiu sp,sp,-24 ; sw s2,16(sp) */
    TRAMP 0x27bdffe8, 0xafb3000c, 0x80017620     /* 3 send, Socket B: addiu sp,sp,-24 ; sw s3,12(sp) */
    TRAMP 0x27bdffe8, 0xafb3000c, 0x800177a0     /* 4 send, Socket A */
    TRAMP 0x27bdff90, 0x24020020, 0x80017860     /* 5 recv:          addiu sp,sp,-112 ; li v0,32 */
    TRAMP 0x27bdffe0, 0xafb50018, 0x80029ba8     /* 6 accept:        addiu sp,sp,-32 ; sw s5,24(sp) */
