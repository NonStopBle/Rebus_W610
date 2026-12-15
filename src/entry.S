.set noreorder
.section .entry0,"ax"
j sae_send
nop
.section .entry1,"ax"
j sae_rx
nop
.section .entry2,"ax"
j sae_ptk
nop
.section .entry3,"ax"
j poll_init
nop
.section .entry4,"ax"
j sae_scan
nop
.section .entry5,"ax"
j sae_mgmt_tx
nop
.section .entry6,"ax"
j sae_action
nop
.section .entry7,"ax"
j sae_disassoc
nop
.section .entry8,"ax"
j sae_deauth
nop
.section .entry9,"ax"
j to_net
nop
.section .text.diag,"ax"
/* classifier jump-table target for action frames: a1 frame, a2 and a3 must reach the stock case unchanged */
.globl sae_action
sae_action:
addiu $sp, $sp, -32
sw $ra, 28($sp)
sw $a1, 16($sp)
sw $a2, 20($sp)
sw $a3, 24($sp)
jal action_rx
move $a0, $a1
lw $ra, 28($sp)
lw $a1, 16($sp)
lw $a2, 20($sp)
lw $a3, 24($sp)
lui $t9, 0x8009
ori $t9, $t9, 0xc704
jr $t9
addiu $sp, $sp, 32
.section .text.call_on,"ax"
.globl call_on
/* a0 pAd, a1 elem, a2 function, a3 top of the private stack */
call_on:
addiu $a3, $a3, -32
sw $ra, 28($a3)
sw $sp, 24($a3)
move $sp, $a3
jalr $a2
nop
lw $ra, 28($sp)
lw $sp, 24($sp)
jr $ra
nop
/* classifier targets for disassoc and deauth: ask leave_rx, then drop the frame or go on to the
 * stock case with a1, a2 and a3 unchanged */
.macro leave name stock
.globl \name
\name:
addiu $sp, $sp, -32
sw $ra, 28($sp)
sw $a1, 16($sp)
sw $a2, 20($sp)
sw $a3, 24($sp)
jal leave_rx
move $a0, $a1
lw $ra, 28($sp)
lw $a1, 16($sp)
lw $a2, 20($sp)
lw $a3, 24($sp)
lui $t9, 0x8009
bnez $v0, 1f
addiu $sp, $sp, 32
ori $t9, $t9, \stock
jr $t9
nop
1: ori $t9, $t9, 0xc6ec
jr $t9
nop
.endm
leave sae_disassoc 0xc744
leave sae_deauth 0xc72c
