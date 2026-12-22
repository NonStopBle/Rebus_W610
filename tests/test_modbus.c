/* The Modbus engine on the PC: a C simulation of the serial port with three slaves. */
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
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
static char rm_val[16] = "0"; static u32 rm_at; static const char *rm_new = "";
static const char *jobs_cfg = "100 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3;1,1,3,1,4,10";
static u32 cfg_at; static const char *cfg_new = ""; static int lastslv;
static u32 gw_at; static u8 gw_req[16]; static int gw_n; static void gw_write(u32, const u8 *, int);
static void thread_delay(u32 t, u32 h) { ticks += t; if (gw_at && ticks == gw_at) gw_write(uart, gw_req, gw_n); if (rm_at && ticks == rm_at) strcpy(rm_val, rm_new); if (cfg_at && ticks == cfg_at) jobs_cfg = cfg_new; if (ticks > limit) longjmp(out, 1); }
static void mutex_lock(void *m) {} static void mutex_unlock(void *m) {}
static void uart_write(u32 h, const u8 *p, int n)
{
    nreq++; assert(crc16(p, n) == 0); lastslv = p[0];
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
static const char *ip_cfg = "1.0.1.1";
static void cfg_get(const char *k, char *v) { if (!strcmp(k, "SYS_RM_PORT")) strcpy(v, rm_val); else if (!strcmp(k, "SYS_RM_IP")) strcpy(v, ip_cfg); else if (!strcmp(k, "M2M_NET2_PORT")) strcpy(v, "0"); else { assert(!strcmp(k, "M2M_MODPOLLT")); strcpy(v, jobs_cfg); } }
static u32 fw_time(u32 *x) { return 1700000000; }
static void *fw_malloc(u32 n) { return mmap(0, (n + 15) & ~15u, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0); }   /* below 4 GB: the engine keeps pointers in 32-bit words */
static void to_net(const u8 *p, int n) { if (nsent < 4) { memcpy(sent[nsent], p, n); sentlen[nsent] = n; } nsent++; }
static void fw_free(void *p) {}
static int fw_strcmp(const char *a, const char *b) { return strcmp(a, b); }
#define disc_beacon(g) ((void)(g))
#define acl_tick(g) ((void)(g))
#include "modbus.c"
static int hflag(const char *c, char f)
{
    for (; *c >= '0' && *c <= '9'; c++);
    for (; *c && *c != ' '; c++) if (*c == f) return 1;
    return 0;
}

/* ---- The text job format of the early W610 builds, kept in the test only: the tests write their jobs as text, and jimg_get() turns the current text into a job image
 * the way the page would upload it (every job as an extra entry, no Rebus blob), so the engine runs the same path as on the board. */
/* Jobs from text: "slave,func,addr,count,type[,every[,value[,live]]];..." (decimal; type = USR number 0-10; every in
 * 10 ms ticks, default the poll interval; an empty slave, function, count or type is the one of the job before, so a device of one type is "13,3,3203,4,7;,,3059,2,9;,,3083"; function 5, 6, 15, 16 write `value` (every 0 = once); live 1 = send this value
 * in its own packet as soon as it is read). "L2,3[,every]" copies job 2 (counting from 0) for slave 3.
 * "G<first>,<count>,<every>,<slave>[,<slave>...]" is "Copy Registers From": the read jobs first .. first + count - 1 (a whole device, counting
 * from 0) again for each slave, under the register ids of the source (job_copy_dev); an empty <every> keeps the source's intervals. */
static void load(struct mtab *t, const char *s, u32 ticks)
{
    long pv[5];                              /* the last plain job: an empty slave, function, count or type repeats it */
    for (int i = 0; i < 5; i++) pv[i] = -1;
    while (*s) {
        int link = 0, k = 0; long f[8];
        for (int i = 0; i < 8; i++) f[i] = -1;
        if (*s == 'G' || *s == 'g') {
            long g[3] = {-1, -1, -1}, sl = -1, lo = -1; int c = 0;
            for (s++;; s++) {
                if (*s >= '0' && *s <= '9') { if (c < 3) g[c] = (g[c] < 0 ? 0 : g[c]) * 10 + *s - '0'; else sl = (sl < 0 ? 0 : sl) * 10 + *s - '0'; }
                else if (*s == '-' && c >= 3 && sl >= 0) { lo = sl; sl = -1; }          /* "a-b": the slaves a to b */
                else if (*s == ',' || *s == ';' || !*s) {
                    if (lo < 0) lo = sl;
                    for (long u = lo; sl >= 0 && u <= sl && u < 256; u++) job_copy_dev(t, g[0], g[1], u, g[2]);     /* one device per slave id; a wrong one is skipped */
                    sl = -1; lo = -1;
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
            for (int i = 0; i < 5; i++) if (i != 2) { if (f[i] < 0) f[i] = pv[i]; else pv[i] = f[i]; }
            int j = job_add(t, f[0], f[1], f[2], f[3], f[5] < 0 ? ticks : f[5], f[4]);
            if (j < 0) continue;
            t->job[j].live = f[7] > 0;
            if (!IS_READ(f[1])) for (int b = 0; b < 4; b++) job_val(t, j)[b] = f[6] < 0 ? 0 : f[6] >> (8 * b);      /* the value of a write */
        }
    }
}

/* Header of the job text: "<ms>[s][t][g][b][d] <jobs>". d = Debug COM (see modbus_run). s = SINGLE, t = Transparent Package, g = Modbus RTU <-> TCP bridge,
 * b = Live apply blocked (a changed text is used only after a restart). */
static void hdr(const char *c, const char **jobs, int *ms, int *batch, int *tr, int *br, int *blk)
{
    int n = 0; *batch = 1; *tr = *br = *blk = 0;
    for (; *c >= '0' && *c <= '9'; c++) n = n * 10 + *c - '0';
    for (; *c && *c != ' '; c++) { if (*c == 's') *batch = 0; if (*c == 't') *tr = 1; if (*c == 'g') *br = 1; if (*c == 'b') *blk = 1; }
    if (*c == ' ') c++;
    *ms = n; *jobs = c;
}


static u8 timg[JIMG_MAX]; static const char *timg_for;
const u8 *jimg_get(void)
{
    if (timg_for == jobs_cfg) return timg;
    timg_for = jobs_cfg;
    const char *js; int ms, batch, tr, br, blk;
    hdr(jobs_cfg, &js, &ms, &batch, &tr, &br, &blk);
    static struct mtab *sc; if (!sc) { sc = malloc(tab_size(JOBS_MAX, DEFS_MAX, VALS_MAX)); tab_init(sc, JOBS_MAX, DEFS_MAX, VALS_MAX); } else tab_reset(sc);
    load(sc, js, (ms + 5) / 10);
    u8 *p = timg; memset(p, 0, sizeof timg);
    memcpy(p, "JBIN", 4); p[8] = ms; p[9] = ms >> 8; p[10] = (batch ? 0 : JF_SINGLE) | (tr ? JF_TRANS : 0) | (br ? JF_BRIDGE : 0) | (blk ? JF_BLOCK : 0) | (hflag(jobs_cfg, 'd') ? JF_DEBUG : 0);
    int n = 0; p[12] = 2;                                  /* the blob: no entries */
    u8 *e = p + JIMG_HDR + 2;
    for (int i = 0; i < sc->nj && n < 255 && (e - p) + JIMG_EXT <= JIMG_MAX; i++) {
        const struct mjob *j = &sc->job[i]; const struct mdef *d = job_def(sc, i); u32 every = d->interval * 10;
        e[0] = j->slave; e[1] = d->func; e[2] = d->addr; e[3] = d->addr >> 8; e[4] = d->count; e[5] = d->count >> 8; e[6] = d->dtype; e[7] = j->live;
        e[8] = every; e[9] = every >> 8;
        if (!IS_READ(d->func)) memcpy(e + 10, job_val(sc, i), 4);
        e += JIMG_EXT; n++;
    }
    p[11] = n; p[6] = 1;
    u16 c = mb_crc(p + 6, e - p - 6); p[4] = c; p[5] = c >> 8;
    return timg;
}
static u32 start_ticks = 1;
static void run(u32 n) { nwrite = reads = maxspan = 0; ticks = 0; limit = n; nreq = nsent = 0; memset(rxb, 0, sizeof rxb); memset(&ram, 0, sizeof ram); if (!setjmp(out)) modbus_run(start_ticks); }
int main(void)
{
    for (int s = 0; s < 3; s++) for (int i = 0; i < 64; i++) regs[s][i] = s * 1000 + i;
    regs[0][2] = 0x3f80; regs[0][3] = 0;                    /* float 1.0 on slave 1, register 2 */
    run(300);
    assert(nsent >= 2 && nreq > 4);
    /* every 'all jobs updated' cycle yields one packet in the USR format */
    u8 *p = sent[0]; int n = sentlen[0];
    assert(p[0] == '#' && p[1] == 0 && p[2] == 'f' && crc16(p, n - 2) == 0 && p[n - 2] == '\r');   /* Rebus 'f' frame, dec_mode 0 */
    int len = p[3] | p[4] << 8; assert(len == (4 + 2) + (4 + 4) + (4 + 8) + (4 + 8) + (4 + 1) && n == 5 + len + 1 + 8 + 2 + 2);
    assert(p[5] == UINT16 && p[6] == 1 && p[7] == 1 && p[8] == 0 && p[9] == 0 && p[10] == 0);   /* slave 1, register id 1, value 0 */
    assert(p[11] == FLOAT32 && p[12] == 1 && p[13] == 2 && p[14] == 0 && p[15] == 0 && p[16] == 0 && p[17] == 0x80 && p[18] == 0x3f);
    assert(p[19] == INT64 && p[20] == 2 && p[21] == 3 && p[23] == 0xf5 && p[24] == 0x03 && p[25] == 0xf4 && p[26] == 0x03);   /* slave 2, registers 1010-1013 */
    assert(p[31] == INT64 && p[32] == 3 && p[33] == 4 && p[35] == 0xdd && p[36] == 0x07 && p[43] == UINT8 && p[44] == 1 && p[45] == 5 && p[47] == 1);   /* slave 3 low register 2013; coil 3 */
    assert(sent[1][5 + len] != p[5 + len]);                 /* flip byte alternates */
    /* Copy Registers From: G<first>,<count>,<every>,<slave>... repeats a device for other slaves under the source's register ids, each with its own values */
    jobs_cfg = "100 1,3,0,1,5,1;1,3,2,2,9,10;G0,2,,2,3"; run(400);
    assert(nsent >= 1); p = sent[0]; n = sentlen[0]; assert(crc16(p, n - 2) == 0 && (p[3] | p[4] << 8) == (4 + 2 + 4 + 4) * 3);
    assert(p[5] == UINT16 && p[6] == 1 && p[7] == 1 && p[9] == 0 && p[10] == 0);                                        /* slave 1, register id 1, register 0 = 0 */
    assert(p[19] == UINT16 && p[20] == 2 && p[21] == 3 && p[22] == 0 && p[23] == 0xe8 && p[24] == 0x03);              /* slave 2 (a plain job here: the image has no links outside the Rebus blob, tests/test_bin.c covers the shared ids): id 3, its own value 1000 */
    assert(p[25] == FLOAT32 && p[26] == 2 && p[27] == 4 && p[28] == 0);                                                 /* slave 2, id 4 */
    assert(p[33] == UINT16 && p[34] == 3 && p[35] == 5 && p[36] == 0 && p[37] == 0xd0 && p[38] == 0x07);              /* slave 3 likewise: 2000 */
    jobs_cfg = "100 1,3,0,1,5,1;G0,1,,1,2;G0,1,5,0,300;G9,1,,2;G0,1,,2"; run(400);                                    /* same unit as the source, a bad slave id, a bad range: skipped; the last G is fine */
    assert(nsent >= 1 && (sent[0][3] | sent[0][4] << 8) == 6 + 6);                                                      /* two jobs: the source and slave 2 */
    {   /* 64 devices x 14 registers: one source device and "2-64" followers (896 jobs, text under the 255 characters of the stock setting) */
        static char big[300]; struct mtab *tb = fw_malloc(tab_size(JOBS_MAX, DEFS_MAX, VALS_MAX)); char *q = big; tab_init(tb, JOBS_MAX, DEFS_MAX, VALS_MAX);
        for (int i = 0; i < 14; i++) q += sprintf(q, "%s1,3,%d,1,5", i ? ";" : "", i);
        q += sprintf(q, ";G0,14,,2-64"); assert(strlen(big) < 255);
        load(tb, big, 100);
        int n = 0, ok = 1; for (int i = 0; i < tb->nj; i++) n += tb->job[i].used;
        for (int i = 14; i < 14 + 63 * 14; i++) ok &= tb->job[i].used && tb->job[i].slave == 2 + (i - 14) / 14 && tb->job[i].src == (i - 14) % 14 + 1;
        assert(n == 896 && ok);
        tab_reset(tb); load(tb, "1,3,0,1,5;G0,1,,2-4,9,11-12", 100);
        n = 0; for (int i = 0; i < tb->nj; i++) n += tb->job[i].used;
        assert(n == 7 && tb->job[3].slave == 4 && tb->job[4].slave == 9 && tb->job[5].slave == 11 && tb->job[6].slave == 12);
        /* an empty slave, function, count or type repeats the job before */
        tab_reset(tb); load(tb, "13,3,3203,4,7;,,3059,2,9;,,3083,;4,,10;,6,5,,,,9", 100);
        assert(tb->job[0].slave == 13 && job_def(tb,0)->func == 3 && job_def(tb,0)->count == 4 && job_def(tb,0)->dtype == 7);
        assert(tb->job[1].slave == 13 && job_def(tb,1)->func == 3 && job_def(tb,1)->addr == 3059 && job_def(tb,1)->count == 2 && job_def(tb,1)->dtype == 9);
        assert(tb->job[2].slave == 13 && job_def(tb,2)->addr == 3083 && job_def(tb,2)->count == 2 && job_def(tb,2)->dtype == 9);
        assert(tb->job[3].slave == 4 && job_def(tb,3)->func == 3 && job_def(tb,3)->addr == 10 && job_def(tb,3)->count == 2 && job_def(tb,3)->dtype == 9);
        assert(tb->job[4].slave == 4 && job_def(tb,4)->func == 6 && job_def(tb,4)->addr == 5 && job_def(tb,4)->count == 1);
    }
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
    /* no connection (stock state 1): polling goes on; a connection coming up (state 2) sends the newest values at once */
    jobs_cfg = "100 1,3,0,1,5,1"; tx_blocked = 1; run(100); assert(nreq > 0); nsent = 0;
    tx_blocked = 2; run(3); assert(nsent >= 1); tx_blocked = 0;
    jobs_cfg = "100 1,3,0,1,5,1;1,3,2,2,9,10;2,4,10,4,3,5;L2,3;1,1,3,1,4,10";
    /* write jobs: function 6 value, 16 two registers, 15 coils, 5 on; interval 0 = once; none of them is in the packet */
    jobs_cfg = "100 1,6,5,1,5,0,1234;1,16,8,2,5,0,305419896;1,15,0,10,5,0,517;1,5,3,1,5,0,1;1,3,0,1,5,1";
    run(200); assert(nwrite == 4 && reads > 3 && nsent >= 1);
    p = sent[0]; assert(p[3] == 6 && p[5] == UINT16);        /* only the read job is in the packet */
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
    /* Live apply: a changed job text is loaded within about a second; 'b' blocks it and the page gets the P line (pend) */
    jobs_cfg = "100 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100 2,3,0,1,5,1"; run(400); cfg_at = 0; assert(lastslv == 2 && !((struct gw *)(unsigned long)rxb[2])->pend);
    jobs_cfg = "100b 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100b 2,3,0,1,5,1"; run(400); cfg_at = 0; assert(lastslv == 1 && ((struct gw *)(unsigned long)rxb[2])->pend);
    jobs_cfg = "100 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100b 2,3,0,1,5,1"; run(400); cfg_at = 0; assert(lastslv == 1 && ((struct gw *)(unsigned long)rxb[2])->pend);
    /* a change that holds more jobs than the table of this start (sized to its config, half as much again): the old jobs go on, the page gets the P line;
     * a change that fits (more jobs, same table) is loaded */
    jobs_cfg = "100 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100 1,3,0,1,5,1;G0,1,,2-60"; run(400); cfg_at = 0;
    assert(lastslv == 1 && ((struct gw *)(unsigned long)rxb[2])->pend && ((struct mtab *)(unsigned long)((struct gw *)(unsigned long)rxb[2])->jobs)->nj == 1);
    jobs_cfg = "100 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100 1,3,0,1,5,1;G0,1,,2-4"; run(400); cfg_at = 0;
    assert(!((struct gw *)(unsigned long)rxb[2])->pend && ((struct mtab *)(unsigned long)((struct gw *)(unsigned long)rxb[2])->jobs)->nj == 4);
    jobs_cfg = "100 1,3,0,1,5,1;1,3,1,1,5"; run(50); { struct mtab *t = (struct mtab *)(unsigned long)((struct gw *)(unsigned long)rxb[2])->jobs; assert(t->jmax == 19 && t->nj == 2); }   /* 2 jobs: room for 2 + 1 + 16 */
    jobs_cfg = "100 1,3,0,1,5,1"; cfg_at = 100; cfg_new = "100 1,3,0,1,5,1;2,3,0,1,5,1"; run(400); cfg_at = 0; assert(lastslv == 2 || lastslv == 1);
    /* Live: the live job is sent at once in its own packet, the other in the aggregated one */
    jobs_cfg = "100 1,3,0,1,5,5,,1;1,3,50,1,5,20"; run(100); assert(nsent >= 3 && sent[0][3] == 6 && sent[0][5] == UINT16);
    /* Power Meter reset: the trigger key changes to seq << 8 | unit while the engine runs (a value present at the start does nothing) */
    regs[0][PM_SEM & 63] = 0x1234;
    jobs_cfg = "100 1,3,0,1,5,1"; strcpy(rm_val, "513"); rm_at = 0; run(300); assert(nwrite == 0 && rxb[3] == 0);
    rm_at = 150; rm_new = "769"; run(400);                      /* sequence 3, unit 1 */
    assert(nwrite == 1 && lastwn == 13 && lastw[0] == 1 && lastw[1] == 16 && lastw[2] == 0x13 && lastw[3] == 0x87 && lastw[5] == 2 && lastw[6] == 4);
    assert(lastw[7] == 0x07 && lastw[8] == 0xe5 && lastw[9] == 0x12 && lastw[10] == 0x34);   /* [2021, semaphore] */
    assert(rxb[3] == (3u << 16 | 1u << 8 | 1) && rxb[2] != 0);   /* done, and the job table is published */
    rm_new = "1033"; run(400); assert(rxb[3] == (4u << 16 | 9u << 8 | 2));                      /* unit 9 does not exist: no reply to the read, no write */
    rm_new = "1282"; run(400); assert(nwrite == 1 && rxb[3] == (5u << 16 | 2u << 8 | 1));      /* unit 2 answers */
    ip_cfg = "1.0.1.0"; rm_new = "1537"; run(400); assert(nwrite == 0 && rxb[3] == (6u << 16 | 1u << 8 | 5)); ip_cfg = "1.0.1.1";   /* Allow External Reset is off */
    /* polling off (Transparent mode): the engine only serves the reset, polls nothing, and gives the serial data back afterwards */
    start_ticks = 0; rm_at = 200; rm_new = "1793"; run(400); assert(reads == 1 && nwrite == 1 && rxb[3] == (7u << 16 | 1u << 8 | 1) && rxb[0] == 0);
    start_ticks = 1;
    rm_at = 0; strcpy(rm_val, "0");
    /* Modbus RTU <-> TCP bridge ("g" flag): a Modbus TCP request becomes RTU on the serial port, the reply comes back with the same transaction id */
    jobs_cfg = "100g"; start_ticks = 1; gw_at = 50; gw_n = 12; memcpy(gw_req, (u8[]){0x12, 0x34, 0, 0, 0, 6, 1, 3, 0, 2, 0, 1}, 12);
    run(200); gw_at = 0;
    assert(reads == 1 && nsent == 1 && sentlen[0] == 11);
    assert(!memcmp(sent[0], (u8[]){0x12, 0x34, 0, 0, 0, 5, 1, 3, 2, 0x3f, 0x80}, 11));
    /* a reply nobody asked for, or a reply with a bad CRC, is dropped */
    corrupt = 1; gw_at = 50; run(200); gw_at = 0; corrupt = 0; assert(nsent == 0);
    jobs_cfg = "100 1,3,0,1,5,1";
    puts("modbus test OK");
}
