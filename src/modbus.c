/* Modbus engine, a second block of flash code at 0x9c115800 (the 12288 bytes before the SAE block).
 * Entered once from the poll thread with the poll interval in 10 ms ticks; never returns.
 * Polls the job table over the data UART, checks and stores the replies, and sends a USR packet to the
 * network when every job has a new value. */
#include "join.h"
#define MAX_SPAN 50           /* a reply (105 bytes) must fit in the 128-byte serial ring */
#include "jobs.h"
#include "gw.h"
#ifndef HOST
#define RAM          ((volatile struct ram *)RAM_ADDR)
#define to_net       FN(void, 0x9c118800 + 76, const u8 *, int)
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
/* One request on the data UART. */
static void send(const u8 *rq, int q)
{
    mutex_lock(UART_MUTEX);
    uart_write(DATA_UART, rq, q);
    mutex_unlock(UART_MUTEX);
}
/* Power Meter reset like Rebus: read the semaphore (register 5679), then write [2021, semaphore] to registers 4999-5000.
 * Returns 1 = done, 2 = no valid reply to the read, 3 = the meter refused the read, 4 = the write was not confirmed. */
#define PM_SEM 5679
#define PM_CMD 4999
static int pm_reset(u8 unit, u8 *rx, u8 *rq, u32 *rd)
{
    const u8 *p; int pn, len, e; u8 d[4];
    drain(rd);
    send(rq, mb_request(rq, unit, 3, PM_SEM, 1, 0));
    len = receive(rx, mb_expect(3, 1), 30, rd);
    e = mb_reply(unit, 3, 1, rx, len, &p, &pn);
    if (e != E_OK) return e == E_EXC ? 3 : 2;
    d[0] = 2021 >> 8; d[1] = 2021; d[2] = p[0]; d[3] = p[1];
    drain(rd);
    send(rq, mb_request(rq, unit, 16, PM_CMD, 2, d));
    len = receive(rx, mb_expect(16, 2), 30, rd);
    return mb_reply(unit, 16, 2, rx, len, &p, &pn) == E_OK ? 1 : 4;
}
/* Jobs from text: "slave,func,addr,count,type[,every[,value[,live]]];..." (decimal; type = USR number 0-10; every in
 * 10 ms ticks, default the poll interval; function 5, 6, 15, 16 write `value` (every 0 = once); live 1 = send this value
 * in its own packet as soon as it is read). "L2,3[,every]" copies job 2 (counting from 0) for slave 3.
 * "G<first>,<count>,<every>,<slave>[,<slave>...]" is "Copy Registers From": the read jobs first .. first + count - 1 (a whole device, counting
 * from 0) again for each slave, under the register ids of the source (job_copy_dev); an empty <every> keeps the source's intervals. */
static void load(struct mjob *t, const char *s, u32 ticks)
{
    while (*s) {
        int link = 0, k = 0; long f[8];
        for (int i = 0; i < 8; i++) f[i] = -1;
        if (*s == 'G' || *s == 'g') {
            long g[3] = {-1, -1, -1}, sl = -1; int c = 0;
            for (s++;; s++) {
                if (*s >= '0' && *s <= '9') { if (c < 3) g[c] = (g[c] < 0 ? 0 : g[c]) * 10 + *s - '0'; else sl = (sl < 0 ? 0 : sl) * 10 + *s - '0'; }
                else if (*s == ',' || *s == ';' || !*s) {
                    if (sl >= 0 && sl < 256) job_copy_dev(t, g[0], g[1], sl, g[2]);     /* one device per slave id; a wrong one is skipped */
                    sl = -1;
                    if (*s != ',') break;
                    c++;
                }
            }
            if (*s == ';') s++;
            continue;
        }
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
            for (int b = 0; b < 4; b++) t[j].val[b] = f[6] < 0 ? 0 : f[6] >> (8 * b);      /* the value of a write */
        }
    }
}
/* The Power Meter reset request, checked about once a second. The page writes `seq << 8 | unit` to SYS_RM_PORT (a stock setting nothing else uses)
 * and the settings of the panel to SYS_RM_IP as "unit.brand.model.allow" (4 numbers, a valid IP address to the stock setter).
 * Only when "Allow External Reset" (allow = 1) is saved. With polling on it runs in the polling queue (called between two exchanges, the bus is idle);
 * with polling off (Transparent mode, ticks 0) the engine only does this, and the serial thread hands us the reply bytes for the moment of the reset.
 * Result in RXB[3] = seq << 16 | unit << 8 | r: 0 running, 1 done, 2 no reply, 3 refused, 4 write not confirmed, 5 not allowed. */
static u32 rm_num(const char *s) { u32 v = 0; while (*s >= '0' && *s <= '9') v = v * 10 + *s++ - '0'; return v; }
static int pm_allowed(void)
{
    char c[24]; const char *p = c; int dots = 0;
    c[0] = 0; cfg_get("SYS_RM_IP", c);
    for (; *p && dots < 3; p++) if (*p == '.') dots++;
    return dots == 3 && rm_num(p) == 1;
}
#ifndef disc_beacon
void disc_beacon(struct gw *);
#endif
static void pm_check(u32 *last, u8 *rx, u8 *rq, u32 *rd)
{
    char c[16]; c[0] = 0; cfg_get("SYS_RM_PORT", c);
    u32 v = rm_num(c), base = (v >> 8) << 16 | (v & 255) << 8;
    disc_beacon((struct gw *)(unsigned long)RXB[2]);   /* Discovery: our own datagram once a second */
    if (!v || v == *last) return;
    *last = v;                                      /* every request has a new sequence; a value present at the start is ignored */
    if (!pm_allowed()) { RXB[3] = base | 5; return; }
    RXB[3] = base;
    u32 tap = RXB[0];
    RXB[0] = 1;                                     /* the serial thread gives us the reply bytes while the transparent bridge pauses */
    int r = pm_reset(v & 255, rx, rq, rd);
    RXB[0] = tap;
    RXB[3] = base | r;
}
/* Replaces the stock call of uart_write in the network -> serial paths (patched call sites, see tools/build/ui_slot.py), called by the stock
 * thread with the UART mutex held. A Modbus TCP frame (MBAP: transaction, protocol 0, length, then unit + PDU) becomes an RTU frame (unit + PDU + CRC)
 * while the bridge runs; the transaction id waits for the reply. Everything else, and everything when the bridge is off, goes through untouched. */
void gw_write(u32 h, const u8 *b, int n)
{
    struct gw *g = (struct gw *)(unsigned long)RXB[2];
    if (g && g->on && n >= 8 && n <= 260 && !b[2] && !b[3] && (b[4] << 8 | b[5]) == n - 6) {
        int m = n - 6;
        for (int i = 0; i < m; i++) g->tx[i] = b[6 + i];
        u16 c = mb_crc(g->tx, m);
        g->tx[m] = c; g->tx[m + 1] = c >> 8;
        g->txn = b[0] << 8 | b[1]; g->txv = 1;
        uart_write(h, g->tx, m + 2);
        return;
    }
    uart_write(h, b, n);
}
/* The bridge: collect what the serial port sends, and when it is silent for 30 ms and the bytes are one RTU frame with a good CRC, send it to the
 * network as Modbus TCP with the transaction id of the waiting request. Frames nobody asked for are dropped. */
static void gw_run(struct gw *g, u8 *rx, u8 *out, u8 *rq, u32 *rd)
{
    int len = 0; u32 quiet = 0, chk = 0, last = 0;
    char c[16]; c[0] = 0; cfg_get("SYS_RM_PORT", c); last = rm_num(c);
    g->on = 1;
    RXB[0] = 1;
    drain(rd);
    for (;;) {
        thread_delay(1, 0);
        if (++chk >= 100) { chk = 0; pm_check(&last, rx, rq, rd); drain(rd); len = 0; }
        u32 wr = RXB[1];
        if (wr != *rd) {
            if (wr - *rd > 128) *rd = wr - 128;
            while (*rd != wr && len < RXMAX) rx[len++] = RXD[(*rd)++ & 127];
            quiet = 0;
        } else if (len && ++quiet >= 3) {
            if (len >= 4 && !mb_crc(rx, len) && g->txv) {
                out[0] = g->txn >> 8; out[1] = g->txn; out[2] = 0; out[3] = 0; out[4] = (len - 2) >> 8; out[5] = len - 2;
                for (int i = 0; i < len - 2; i++) out[6 + i] = rx[i];
                g->txv = 0;
                to_net(out, len + 4);
            }
            len = 0;
        }
    }
}
static void zero(void *p, int n) { for (u8 *q = p; n--;) *q++ = 0; }

__attribute__((section(".text.run")))
void modbus_run(u32 ticks)
{
    struct mjob *t = fw_malloc(sizeof(struct mjob) * JOBS_MAX);
    u8 *rx = fw_malloc(RXMAX + 16), *pk = fw_malloc(PACK_MAX), *rq = fw_malloc(16 + 2 * WR_REGS);
    u32 now = 0, rd = 0, got[(JOBS_MAX + 31) / 32]; u8 flip = 0, wd[2 * WR_REGS];
    int batch = 1, transparent = 0, bridge = 0;
    if (!t || !rx || !pk || !rq) for (;;) thread_delay(1000, 0);
    zero(t, sizeof(struct mjob) * JOBS_MAX); zero(got, sizeof got);
    struct gw *g = fw_malloc(sizeof(struct gw));
    if (!g) for (;;) thread_delay(1000, 0);
    zero(g, sizeof(struct gw));
    g->jobs = (u32)(unsigned long)t;
    RXB[2] = (u32)(unsigned long)g;                 /* the page handler vals_page (uipage.c) reads the job table through this, gw_write the bridge state */
    u32 last = 0, chk = 0;
    char *cfg = fw_malloc(CFGMAX);                  /* the job text can be longer than the 85 bytes of the short settings */
    if (!cfg) for (;;) thread_delay(1000, 0);
    cfg[0] = 0;
    cfg_get("M2M_NET2_PORT", cfg); g->disc = !fw_strcmp(cfg, "5501");   /* Socket B on 5501 = Discovery (read at the start) */
    cfg[0] = 0;
    cfg_get("SYS_RM_PORT", cfg); last = rm_num(cfg);   /* Power Meter reset trigger: remember the value so a reboot does not repeat it */
    if (!ticks) {                                   /* Modbus polling is off: the serial data is a transparent bridge; only the Power Meter request is served */
        for (;;) { thread_delay(100, 0); pm_check(&last, rx, rq, &rd); }
    }
    cfg[0] = 0;
    cfg_get("M2M_MODPOLLT", cfg);                   /* "<ms> <jobs>" saved by the Modbus panel of the application page */
    const char *js = cfg;
    while (*js >= '0' && *js <= '9') js++;
    for (; *js && *js != ' '; js++) { if (*js == 's') batch = 0; if (*js == 't') transparent = 1; if (*js == 'g') bridge = 1; }   /* 123s = SINGLE, 123t = Transparent Package, 123g = Modbus RTU <-> TCP bridge */
    if (*js == ' ') js++;
    if (bridge) gw_run(g, rx, pk, rq, &rd);       /* does not return; no jobs are polled */
    load(t, js, ticks);
    if (!t[0].used) for (;;) { thread_delay(100, 0); pm_check(&last, rx, rq, &rd); }   /* no job saved: idle, serial data keeps going to the network */
    RXB[0] = 1;                                     /* serial thread: give received bytes to us, not the network */

    for (;;) {
        thread_delay(1, 0);
        now++;
        if (++chk >= 100) { chk = 0; pm_check(&last, rx, rq, &rd); }
        if (TX_BLOCKED == 1) continue;
        int i = job_next(t, now);
        if (i < 0) continue;
        u8 idx[JOBS_MAX]; u16 start, count;
        int n = job_group(t, i, now, idx, &start, &count, batch);
        u8 slave = t[i].slave, func = t[i].func;
        job_wdata(&t[i], wd);

        drain(&rd);
        int q = mb_request(rq, slave, func, start, count, wd);
        send(rq, q);

        int len = receive(rx, mb_expect(func, count), 30, &rd);
        const u8 *d; int dn;
        int e = mb_reply(slave, func, count, rx, len, &d, &dn);
        if (!IS_READ(func) && !t[i].interval) t[i].used = 0;        /* a write with every 0 is done once */
        if (e == E_OK && transparent) { to_net(rx, len); continue; } /* Transparent Package: the reply as it came */
        for (int m = 0; m < n; m++) {
            int k = idx[m];
            if (e == E_OK) job_store(t, k, start, d, dn); else t[k].ok = 0;
            if (e == E_OK) got[k >> 5] |= 1u << (k & 31);
            if (e == E_OK && t[k].live) to_net(pk, job_pack(t, flip ^= 1, fw_time(0), pk, k));   /* live job: its own packet */
        }
        /* a packet when every job has a new value since the last one */
        int all = 0;
        for (int k = 0; k < JOBS_MAX; k++)
            if (t[k].used && IS_READ(t[k].func) && !t[k].live) { if (!(got[k >> 5] >> (k & 31) & 1)) { all = 0; break; } all = 1; }
        if (all && !transparent) {
            to_net(pk, job_pack(t, flip ^= 1, fw_time(0), pk, -1));
            zero(got, sizeof got);
        }
    }
}
