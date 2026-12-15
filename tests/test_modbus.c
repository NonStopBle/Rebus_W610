/* The Modbus engine on the PC: a C simulation of the serial port with three slaves. */
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define HOST
#define __attribute__(x)
#include "join.h"
static struct ram ram;
#define RAM (&ram)
static u32 uart = 1, ticks, limit, tx_blocked; static jmp_buf out;
#define DATA_UART uart
#define UART_MUTEX 0
#define TX_BLOCKED tx_blocked
static u32 rxb[4 + 32];                                 /* the serial ring: active, written, 128 bytes at +16 */
#define RXB rxb
static int nreq, nsent; static u8 sent[4][400]; static int sentlen[4];
static u16 regs[3][64]; static int silent_slave = 99, corrupt, nwrite, reads, maxspan; static u8 lastw[40]; static int lastwn;
static u16 crc16(const u8 *p, int n) { u16 c = 0xffff; while (n--) { c ^= *p++; for (int i = 0; i < 8; i++) c = c & 1 ? c >> 1 ^ 0xa001 : c >> 1; } return c; }
static void thread_delay(u32 t, u32 h) { ticks += t; if (ticks > limit) longjmp(out, 1); }
static void mutex_lock(void *m) {} static void mutex_unlock(void *m) {}
static void uart_write(u32 h, const u8 *p, int n)
{
    nreq++; assert(crc16(p, n) == 0);
    if (p[1] == 5 || p[1] == 6 || p[1] == 15 || p[1] == 16) { nwrite++; memcpy(lastw, p, n); lastwn = n; } else { assert(n == 8); reads++; if ((p[4] << 8 | p[5]) > maxspan) maxspan = p[4] << 8 | p[5]; }
    int s = p[0], a = p[2] << 8 | p[3], c = p[4] << 8 | p[5];
    if (s == silent_slave || s < 1 || s > 3) return;
    u8 r[300]; int k;
    if (p[1] == 3 || p[1] == 4) { r[0] = s; r[1] = p[1]; r[2] = 2 * c; for (int i = 0; i < c; i++) { r[3 + 2 * i] = regs[s - 1][(a + i) & 63] >> 8; r[4 + 2 * i] = regs[s - 1][(a + i) & 63]; } k = 3 + 2 * c; }
    else if (p[1] == 1) { r[0] = s; r[1] = 1; r[2] = (c + 7) / 8; for (int i = 0; i < r[2]; i++) r[3 + i] = 0xff; k = 3 + r[2]; }
    else if (p[1] == 5 || p[1] == 6 || p[1] == 15 || p[1] == 16) { memcpy(r, p, 6); k = 6; }
    else { r[0] = s; r[1] = p[1] | 0x80; r[2] = 1; k = 3; }
    u16 x = crc16(r, k); r[k] = x; r[k + 1] = x >> 8; k += 2;
    if (corrupt) r[k - 1] ^= 1;
    for (int i = 0; i < k; i++) ((u8 *)rxb)[16 + (rxb[1]++ & 127)] = r[i];   /* what stub_rx does */
}
static const char *jobs_cfg = "100 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3;1,1,3,1,4,10";
static void cfg_get(const char *k, char *v) { assert(!strcmp(k, "M2M_MODPOLLT")); strcpy(v, jobs_cfg); }
static void *fw_malloc(u32 n) { return calloc(1, n); }
static void to_net(const u8 *p, int n) { if (nsent < 4) { memcpy(sent[nsent], p, n); sentlen[nsent] = n; } nsent++; }
#include "modbus.c"
static void run(u32 n) { nwrite = reads = maxspan = 0; ticks = 0; limit = n; nreq = nsent = 0; memset(rxb, 0, sizeof rxb); memset(&ram, 0, sizeof ram); if (!setjmp(out)) modbus_run(1); }
int main(void)
{
    for (int s = 0; s < 3; s++) for (int i = 0; i < 64; i++) regs[s][i] = s * 1000 + i;
    regs[0][2] = 0x3f80; regs[0][3] = 0;                    /* float 1.0 on slave 1, register 2 */
    run(300);
    assert(nsent >= 2 && nreq > 4);
    /* every 'all jobs updated' cycle yields one packet in the USR format */
    u8 *p = sent[0]; int n = sentlen[0];
    assert(p[0] == '#' && p[1] == 'f' && crc16(p, n - 2) == 0 && p[n - 2] == '\r');
    int len = p[2] | p[3] << 8; assert(len == (1 + 2) + (1 + 4) + (1 + 8) + (1 + 8) + (1 + 1));
    assert(p[4] == UINT16 && p[5] == 0 && p[6] == 0);       /* slave 1 reg 0 = 0 */
    assert(p[7] == FLOAT32 && p[8] == 0 && p[9] == 0 && p[10] == 0x80 && p[11] == 0x3f);
    assert(p[12] == INT64 && p[13] == 0xf5 && p[14] == 0x03 && p[15] == 0xf4 && p[16] == 0x03);   /* slave 2, registers 1010-1013 */
    assert(p[21] == INT64 && p[22] == 0xdd && p[23] == 0x07 && p[30] == UINT8 && p[31] == 1);   /* slave 3 low register 2013; coil 3 */
    assert(sent[1][4 + len] != p[4 + len]);                 /* flip byte alternates */
    /* no jobs saved: nothing is polled and the serial data keeps going to the network (the tap stays off) */
    jobs_cfg = "200"; run(20); assert(nreq == 0 && nsent == 0 && rxb[0] == 0);
    jobs_cfg = ";;x,,;L9,2;9,9,9"; run(20); assert(nreq == 0 && rxb[0] == 0);              /* only wrong jobs */
    jobs_cfg = "100 7,3,0,1,5"; run(20); assert(nreq >= 1 && nsent == 0 && rxb[0] == 1);   /* one job, nobody answers */
    jobs_cfg = "100 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3;1,1,3,1,4,10";
    /* a silent slave: nothing is sent, the engine keeps polling the others */
    silent_slave = 2; run(400); assert(nsent == 0 && nreq > 6);
    /* corrupted replies are rejected */
    silent_slave = 99; corrupt = 1; run(300); assert(nsent == 0 && nreq > 4);
    corrupt = 0;
    /* network down: nothing is polled */
    tx_blocked = 1; run(100); assert(nreq == 0); tx_blocked = 0;
    /* write jobs: function 6 value, 16 two registers, 15 coils, 5 on; interval 0 = once; none of them is in the packet */
    jobs_cfg = "100 1,6,5,1,5,0,1234;1,16,8,2,5,0,305419896;1,15,0,10,5,0,517;1,5,3,1,5,0,1;1,3,0,1,5,1";
    run(200); assert(nwrite == 4 && reads > 3 && nsent >= 1);
    p = sent[0]; assert(p[2] == 3 && p[4] == UINT16);        /* only the read job is in the packet */
    jobs_cfg = "100 1,6,5,1,5,0,1234";  run(100); assert(nwrite == 1 && lastwn == 8 && lastw[1] == 6 && lastw[4] == 0x04 && lastw[5] == 0xd2 && nsent == 0);
    jobs_cfg = "100 1,16,8,2,5,0,305419896"; run(100); assert(lastwn == 13 && lastw[6] == 4 && lastw[7] == 0x12 && lastw[8] == 0x34 && lastw[9] == 0x56 && lastw[10] == 0x78);
    jobs_cfg = "100 1,15,0,10,5,0,517"; run(100); assert(lastwn == 11 && lastw[6] == 2 && lastw[7] == 5 && lastw[8] == 2);
    jobs_cfg = "100 1,5,3,1,5,0,1"; run(100); assert(lastw[4] == 0xff && lastw[5] == 0);
    jobs_cfg = "10 1,6,5,1,5,,7"; run(100); assert(nwrite > 3);   /* a write with an interval repeats */
    /* SINGLE: neighbouring registers are read one by one; BATCH merges them */
    jobs_cfg = "100 1,3,0,1,5,1;1,3,1,1,5,1;1,3,2,1,5,1"; run(60); assert(maxspan == 3);
    jobs_cfg = "100s 1,3,0,1,5,1;1,3,1,1,5,1;1,3,2,1,5,1"; run(60); assert(maxspan == 1 && reads >= 3 && nsent >= 1);
    /* Transparent Package: every valid reply goes to the network as it came, no aggregated packet */
    jobs_cfg = "100t 1,3,0,2,5,10"; run(60); assert(nsent >= 2 && sentlen[0] == 9 && sent[0][0] == 1 && sent[0][1] == 3 && sent[0][2] == 4 && crc16(sent[0], 9) == 0);
    /* Live: the live job is sent at once in its own packet, the other in the aggregated one */
    jobs_cfg = "100 1,3,0,1,5,5,,1;1,3,50,1,5,20"; run(100); assert(nsent >= 3 && sent[0][2] == 3 && sent[0][4] == UINT16);
    puts("modbus test OK");
}
