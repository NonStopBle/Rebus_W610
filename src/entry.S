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
