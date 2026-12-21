/* Run in RAM (old heartbeat region). Until the poll thread sets "enabled" (first word of
 * struct ram), each one goes straight to stock code. */
.set noreorder
.set noat
.section .text.hooks,"ax"

/* replaces the classifier's jump-table target for management subtype 11 (auth);
 * a1 frame, a2 &machine, a3 &msgtype; v0 = 1 means accepted */
.globl stub_classify
stub_classify:
    lui   $v0, 0x8002
    lw    $v0, -23440($v0)        /* 0x8001a470 */
    beqz  $v0, 1f
    lbu   $v0, 24($a1)
    li    $v1, 3
    bne   $v0, $v1, 1f
    lbu   $v0, 25($a1)
    bnez  $v0, 1f
    li    $v0, 19
    sw    $v0, 0($a2)
    li    $v0, 2
    sw    $v0, 0($a3)
    lui   $t9, 0x8009
    ori   $t9, $t9, 0xc6f0        /* stock epilogue */
    jr    $t9
    li    $v0, 1
1:  lui   $t9, 0x8009
    ori   $t9, $t9, 0xc6c0        /* stock auth case */
    jr    $t9
    nop

/* In ApCliValidateRSNIE's WPA2 AKM loop, replaces "beq v0,a2(=2),match" (its delay slot,
 * li v1,7, stays): also match AKM 8 (SAE), so a WPA3-only AP is accepted as WPA2PSK. */
.globl stub_akm
stub_akm:
    beq   $v0, $a2, 2f
    lui   $t9, 0x8002
    lw    $t9, -23440($t9)
    beqz  $t9, 1f
    li    $t8, 8
    beq   $v0, $t8, 2f
    nop
1:  lui   $t9, 0x8009
    ori   $t9, $t9, 0xbbc4        /* stock: next suite */
    jr    $t9
    nop
2:  lui   $t9, 0x8009
    ori   $t9, $t9, 0xbfb4        /* stock: match */
    jr    $t9
    nop

/* In the EAPOL-Key builder, replaces "li v1,2; sw v1,20(sp)" (version chosen for AES). With SAE,
 * a client (entry type 0x4001, s2) sends key descriptor version 0; 20(sp) keeps 2 (AES key wrap). */
.globl stub_keyver
stub_keyver:
    li    $v1, 2
    sw    $v1, 20($sp)
    lui   $t9, 0x8002
    lw    $t9, -23408($t9)        /* 0x8001a490: struct ram .sae */
    beqz  $t9, 1f
    lw    $t9, 0($s2)
    li    $t8, 16385
    bne   $t9, $t8, 1f
    nop
    move  $v1, $zero
1:  j     0x800da7bc
    nop

/* replaces the PTK derivation call of 4-way message 1; keeps all argument registers and ra */
.globl stub_ptk
stub_ptk:
    lui   $t9, 0x8002
    lw    $t9, -23408($t9)
    beqz  $t9, 1f
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x8814        /* flash: sae_ptk */
    jr    $t9
    nop
1:  j     0x800db574
    nop

/* replaces the auth request sender; a0 pAd, a1 elem */
.globl hook_auth_req
hook_auth_req:
    lui   $v0, 0x8002
    lw    $v0, -23440($v0)
    beqz  $v0, 1f
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x8804        /* flash: sae_send */
    jr    $t9
    nop
1:  lui   $t9, 0x800a
    ori   $t9, $t9, 0x3acc
    jr    $t9
    nop

/* replaces the auth response handler */
.globl hook_auth_rsp
hook_auth_rsp:
    lui   $v0, 0x8002
    lw    $v0, -23440($v0)
    beqz  $v0, 1f
    lbu   $v0, 24($a1)
    li    $v1, 3
    bne   $v0, $v1, 1f
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x880c        /* flash: sae_rx */
    jr    $t9
    nop
1:  lui   $t9, 0x800a
    ori   $t9, $t9, 0x2bec
    jr    $t9
    nop

/* Entry of strcmp (returns 0 = equal) and of the case-insensitive compare (returns 1 = equal):
 * "WPA3SAE" and "WPA3MIX" count as "WPA2PSK" (0x801b93f8), so the driver sets up a WPA2PSK client
 * while the saved setting keeps the chosen name. */
.macro wpa3name ret
    lui   $t9, 0x801c
    addiu $t9, $t9, -27656
    bne   $a1, $t9, 9f
    nop
    lbu   $t9, 0($a0)
    li    $t8, 'W'
    bne   $t9, $t8, 9f
    lbu   $t9, 3($a0)
    li    $t8, '3'
    bne   $t9, $t8, 9f
    nop
    jr    $ra
    li    $v0, \ret
9:
.endm

.globl stub_strcmp
stub_strcmp:
    wpa3name 0
    or    $v0, $a1, $a0
    j     0x801ab598
    andi  $v0, $v0, 3

.globl stub_casecmp
stub_casecmp:
    wpa3name 1
    addiu $sp, $sp, -16
    j     0x800e2b10
    sw    $s2, 8($sp)

/* In the driver's site survey line builder (s2 scan entry, sp security text), replaces
 * "jal strlen; move a0,s4": let the flash code rename SAE networks first. */
.globl stub_scan
stub_scan:
    lui   $t9, 0x8002
    lw    $t9, -23404($t9)        /* 0x8001a494: struct ram .scan */
    beqz  $t9, 1f
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x8824        /* flash: sae_scan */
    move  $a0, $s2
    jalr  $t9
    move  $a1, $sp
1:  lui   $t9, 0x801a
    ori   $t9, $t9, 0xb7c0
    jalr  $t9                     /* strlen */
    move  $a0, $s4
    lui   $t9, 0x800d
    ori   $t9, $t9, 0x20e0
    jr    $t9
    nop

/* The web page's survey table calls every unknown security "WPA2PSK" (s1 = driver's text,
 * 68(sp) = name shown). Keep "WPA3SAE" / "WPA3MIX". */
.globl stub_survey
stub_survey:
    lbu   $t9, 0($s1)
    li    $t8, 'W'
    bne   $t9, $t8, 1f
    lbu   $t9, 3($s1)
    li    $t8, '3'
    bne   $t9, $t8, 1f
    nop
    lwr   $v0, 0($s1)
    lwl   $v0, 3($s1)
    lwr   $v1, 4($s1)
    lwl   $v1, 7($s1)
    sw    $v0, 68($sp)
    sw    $v1, 72($sp)
    j     0x80012874
    sb    $zero, 75($sp)
1:  lui   $t9, 0x801c
    lw    $v0, -27656($t9)        /* "WPA2PSK" */
    lw    $v1, -27652($t9)
    sw    $v0, 68($sp)
    j     0x80012874
    sw    $v1, 72($sp)

/* In PeerAddBAReqAction, replaces "jal send" for the AddBA response (a0 pAd, a1 queue, a2 frame,
 * a3 length). The slot holds the stock sender until a WPA3 pairwise key exists. */
.globl stub_batx
stub_batx:
    lui   $t9, %hi(batx_slot)
    lw    $t9, %lo(batx_slot)($t9)
    jr    $t9
    nop

/* Tap on the stock serial thread (uart_thread, 0x80023900): replaces the first two instructions of the function that
 * sends received serial data to the network (0x800207d8, a0 data, a1 length). While the Modbus engine is active
 * (word 0 of rxb) and the caller is uart_thread, the bytes go into the ring in rxb and are not forwarded; every
 * other call runs the stock function after its two replaced instructions. Only t0-t8 are used. */
.globl stub_rx
stub_rx:
    lui   $t0, 0x8002
    addiu $t0, $t0, -0x5c28       /* rxb = 0x8001a3d8: +0 active, +4 bytes written, +16 ring of 128 bytes */
    lw    $t1, 0($t0)
    beqz  $t1, 9f
    lui   $t5, 0x8002
    ori   $t5, $t5, 0x3900
    subu  $t5, $ra, $t5           /* caller inside uart_thread (0x80023900-0x80024180)? */
    sltiu $t6, $t5, 0x880
    beqz  $t6, 9f
    sltiu $t6, $a1, 513
    beqz  $t6, 9f
    lw    $t2, 4($t0)
    move  $t4, $a0
    addu  $t3, $a0, $a1
1:  beq   $t4, $t3, 2f
    nop
    lbu   $t7, 0($t4)
    andi  $t8, $t2, 127
    addu  $t8, $t8, $t0
    sb    $t7, 16($t8)
    addiu $t2, $t2, 1
    b     1b
    addiu $t4, $t4, 1
2:  sw    $t2, 4($t0)
    jr    $ra
    move  $v0, $zero
9:  lui   $v0, 0x8025             /* the two replaced instructions */
    lw    $v1, -19724($v0)
    lui   $t9, 0x8002
    ori   $t9, $t9, 0x07e0        /* 0x800207e0 */
    jr    $t9
    nop

/* Replaces the "jal recv" of the Socket B thread (0x80028c38; its delay slot sets a2 = 4096): a jump to disc_recv in the Modbus block
 * (word 3 there), which returns to the thread. */
.globl stub_disc
stub_disc:
    lui   $t9, 0x9c11
    ori   $t9, $t9, 0x400c        /* MB_BASE + 12 (modbus.ld); check_flash.py asserts it */
    jr    $t9
    nop

.section .rxbuf,"aw"
.globl rxb
rxb:
    .space 144

.section .slot,"aw"
.globl batx_slot
batx_slot:
    .word 0x800bd3d0
