/* Modbus engine, a second block of flash code at 0x9c116800 (the 8192 bytes before the SAE block).
 * Entered once from the poll thread with the poll interval in 10 ms ticks; never returns.
 * Polls the job table over the data UART, checks and stores the replies, and sends a USR packet to the
 * network when every job has a new value. */
#include "join.h"
#define MAX_SPAN 50           /* a reply (105 bytes) must fit in the 128-byte serial ring */
#include "jobs.h"
#ifndef HOST
#define RAM          ((volatile struct ram *)RAM_ADDR)
#define fw_malloc    FN(void *, 0x801a32e4, u32)
#define to_net       FN(void, 0x9c118800 + 76, const u8 *, int)
#define RXB          ((volatile u32 *)0x8001a3d8)   /* serial ring, filled by stub_rx (hooks.S) */
#endif
#define RXD          ((volatile u8 *)(RXB + 4))     /* 128 bytes at rxb + 16 */
#define RXMAX 300

/* Forget what the serial thread has collected so far. */
static void drain(u32 *rd) { *rd = RXB[1]; }
/* Wait for a reply of up to want bytes; ends early on an exception reply or silence of `quiet` ticks. */
static int receive(u8 *b, int want, u32 quiet, u32 *rd)
{
    int len = 0;
    for (u32 w = 0; w < quiet;) {
        thread_delay(1, 0);
        u32 wr = RXB[1];
        if (wr == *rd) { w++; }
        else {
            if (wr - *rd > 128) *rd = wr - 128;                 /* the ring wrapped over unread bytes */
            while (*rd != wr && len < RXMAX) b[len++] = RXD[(*rd)++ & 127];
            w = 0;
        }
        if (len >= 5 && (len >= want || (b[1] & 0x80))) break;
    }
    return len;
}
/* Jobs from text: "slave,func,addr,count,type[,every[,value[,live]]];..." (decimal; type = USR number 0-10; every in
 * 10 ms ticks, default the poll interval; function 5, 6, 15, 16 write `value` (every 0 = once); live 1 = send this value
 * in its own packet as soon as it is read). "L2,3[,every]" copies job 2 (counting from 0) for slave 3. */
static void load(struct mjob *t, const char *s, u32 ticks)
{
    while (*s) {
        int link = 0, k = 0; long f[8];
        for (int i = 0; i < 8; i++) f[i] = -1;
        if (*s == 'L' || *s == 'l') { link = 1; s++; }
        for (; *s && *s != ';'; s++) {
            if (*s >= '0' && *s <= '9') f[k] = (f[k] < 0 ? 0 : f[k]) * 10 + *s - '0';
            else if (*s == ',' && k < 7) k++;
        }
        if (*s == ';') s++;
        if (link) job_link(t, f[0], f[1], f[2] < 0 ? ticks : f[2]);
        else {
            int j = job_add(t, f[0], f[1], f[2], f[3], f[5] < 0 ? ticks : f[5], f[4]);
            if (j < 0) continue;
            t[j].live = f[7] > 0;
            for (int b = 0; b < 4; b++) t[j].val[b] = f[6] >> (8 * b);      /* the value of a write */
        }
    }
}
static void zero(void *p, int n) { for (u8 *q = p; n--;) *q++ = 0; }

__attribute__((section(".text.run")))
void modbus_run(u32 ticks)
{
    struct mjob *t = fw_malloc(sizeof(struct mjob) * JOBS_MAX);
    u8 *rx = fw_malloc(RXMAX + 16), *pk = fw_malloc(4 + 9 * JOBS_MAX + 5), *rq = fw_malloc(16 + 2 * WR_REGS);
    u32 now = 0, rd = 0, got[2] = {0, 0}; u8 flip = 0, wd[2 * WR_REGS];
    int batch = 1, transparent = 0;
    if (!t || !rx || !pk || !rq) for (;;) thread_delay(1000, 0);
    zero(t, sizeof(struct mjob) * JOBS_MAX);
    char cfg[85];
    cfg[0] = 0;
    cfg_get("M2M_MODPOLLT", cfg);                   /* "<ms> <jobs>" saved by the Modbus panel of the application page */
    const char *js = cfg;
    while (*js >= '0' && *js <= '9') js++;
    for (; *js && *js != ' '; js++) { if (*js == 's') batch = 0; if (*js == 't') transparent = 1; }   /* 123s = SINGLE, 123t = Transparent Package */
    if (*js == ' ') js++;
    load(t, js, ticks);
    if (!t[0].used) for (;;) thread_delay(1000, 0); /* no job saved: idle, serial data keeps going to the network */
    RXB[0] = 1;                                     /* serial thread: give received bytes to us, not the network */

    for (;;) {
        thread_delay(1, 0);
        now++;
        if (TX_BLOCKED == 1) continue;
        int i = job_next(t, now);
        if (i < 0) continue;
        u8 idx[JOBS_MAX]; u16 start, count;
        int n = job_group(t, i, now, idx, &start, &count, batch);
        u8 slave = t[i].slave, func = t[i].func;
        job_wdata(&t[i], wd);

        drain(&rd);
        int q = mb_request(rq, slave, func, start, count, wd);
        mutex_lock(UART_MUTEX);
        uart_write(DATA_UART, rq, q);
        mutex_unlock(UART_MUTEX);

        int len = receive(rx, mb_expect(func, count), 30, &rd);
        const u8 *d; int dn;
        int e = mb_reply(slave, func, count, rx, len, &d, &dn);
        if (!IS_READ(func) && !t[i].interval) t[i].used = 0;        /* a write with every 0 is done once */
        if (e == E_OK && transparent) { to_net(rx, len); continue; } /* Transparent Package: the reply as it came */
        for (int m = 0; m < n; m++) {
            int k = idx[m];
            if (e == E_OK) job_store(t, k, start, d, dn); else t[k].ok = 0;
            if (e == E_OK) got[k >> 5] |= 1u << (k & 31);
            if (e == E_OK && t[k].live) to_net(pk, job_pack(t, flip ^= 1, pk, k));   /* live job: its own packet */
        }
        /* a packet when every job has a new value since the last one */
        int all = 0;
        for (int k = 0; k < JOBS_MAX; k++)
            if (t[k].used && IS_READ(t[k].func) && !t[k].live) { if (!(got[k >> 5] >> (k & 31) & 1)) { all = 0; break; } all = 1; }
        if (all && !transparent) {
            to_net(pk, job_pack(t, flip ^= 1, pk, -1));
            got[0] = got[1] = 0;
        }
    }
}
