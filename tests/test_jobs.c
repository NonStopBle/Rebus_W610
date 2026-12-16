/* Job engine on the PC. */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "jobs.h"
static struct mjob t[JOBS_MAX];
static void seal(u8 *f, int n) { u16 c = mb_crc(f, n); f[n] = c; f[n + 1] = c >> 8; }
int main(void)
{
    u8 f[300], d[8]; const u8 *dp; int dn, n;
    /* known frame: slave 1, read 1 holding register at 0 -> 01 03 00 00 00 01 84 0A */
    n = mb_request(f, 1, 3, 0, 1, 0); assert(n == 8 && f[6] == 0x84 && f[7] == 0x0a);
    /* writes */
    u8 w[4] = {1, 2, 3, 4}; n = mb_request(f, 2, 16, 0x10, 2, w);
    assert(n == 13 && f[4] == 0 && f[5] == 2 && f[6] == 4 && f[7] == 1 && f[10] == 4 && mb_crc(f, n) == 0);
    u8 on[2] = {0xff, 0}; n = mb_request(f, 2, 5, 3, 1, on); assert(n == 8 && f[4] == 0xff && mb_crc(f, n) == 0);
    n = mb_request(f, 2, 6, 3, 1, w); assert(n == 8 && f[4] == 1 && f[5] == 2);
    u8 bits[2] = {0xcd, 0x01}; n = mb_request(f, 2, 15, 0, 10, bits);
    assert(n == 11 && f[5] == 10 && f[6] == 2 && f[7] == 0xcd && mb_crc(f, n) == 0);
    assert(!mb_request(f, 2, 7, 0, 1, 0));
    /* replies */
    u8 r[16] = {1, 3, 2, 0x12, 0x34}; seal(r, 5);
    assert(mb_reply(1, 3, 1, r, 7, &dp, &dn) == E_OK && dn == 2 && dp[0] == 0x12);
    assert(mb_reply(1, 3, 1, r, 6, &dp, &dn) == E_SHORT);
    assert(mb_reply(1, 3, 2, r, 7, &dp, &dn) == E_MISMATCH);          /* wrong byte count */
    r[3] ^= 1; assert(mb_reply(1, 3, 1, r, 7, &dp, &dn) == E_CRC); r[3] ^= 1;
    assert(mb_reply(2, 3, 1, r, 7, &dp, &dn) == E_MISMATCH && mb_reply(1, 4, 1, r, 7, &dp, &dn) == E_MISMATCH);
    u8 e[8] = {1, 0x83, 2}; seal(e, 3); assert(mb_reply(1, 3, 1, e, 5, &dp, &dn) == E_EXC);
    e[3] ^= 1; assert(mb_reply(1, 3, 1, e, 5, &dp, &dn) == E_CRC);
    u8 wr[8] = {2, 16, 0, 0x10, 0, 2}; seal(wr, 6); assert(mb_reply(2, 16, 2, wr, 8, &dp, &dn) == E_OK);
    u8 co[8] = {1, 1, 2, 0x05, 0}; seal(co, 5); assert(mb_reply(1, 1, 10, co, 7, &dp, &dn) == E_OK && dn == 2);
    assert(mb_expect(3, 4) == 13 && mb_expect(1, 9) == 7 && mb_expect(16, 4) == 8);

    /* write jobs: stored, with their data; not linkable; limits */
    int w6 = job_add(t, 1, 6, 5, 9, 0, UINT16); assert(w6 == 0 && t[w6].count == 1);
    t[w6].val[0] = 0x34; t[w6].val[1] = 0x12; u8 wd[2 * WR_REGS]; job_wdata(&t[w6], wd); assert(wd[0] == 0x12 && wd[1] == 0x34);
    assert(job_link(t, w6, 2, 5) < 0 && job_add(t, 1, 16, 0, WR_REGS + 1, 0, UINT16) < 0 && job_add(t, 1, 15, 0, 33, 0, UINT16) < 0);
    assert(job_add(t, 1, 5, 0, 1, 0, UINT8) == 1 && job_add(t, 1, 15, 0, 32, 0, UINT8) == 2 && job_add(t, 1, 16, 0, WR_REGS, 0, UINT8) == 3);
    memset(t, 0, sizeof t);
    /* adding, limits, linking */
    assert(job_add(t, 1, 7, 0, 1, 10, UINT16) < 0 && job_add(t, 1, 3, 0, 0, 10, UINT16) < 0);
    assert(job_add(t, 1, 3, 0, 1, 10, 99) < 0 && job_add(t, 1, 3, 0, 1, 10, FLOAT32) < 0);   /* 1 register cannot hold FLOAT32 */
    int a = job_add(t, 1, 3, 100, 2, 10, FLOAT32); assert(a == 0);
    int l = job_link(t, a, 2, 20); assert(l == 1 && t[l].slave == 2 && t[l].addr == 100 && t[l].dtype == FLOAT32 && t[l].interval == 20);
    assert(job_link(t, 5, 2, 20) < 0);
    memset(t, 0, sizeof t);
    for (int i = 0; i < JOBS_MAX; i++) assert(job_add(t, 1, 3, 1000 * (i & 1), 1, 10, UINT16) == i);
    assert(job_add(t, 1, 3, 0, 1, 10, UINT16) < 0);

    /* scheduler: due order, wrap around */
    memset(t, 0, sizeof t);
    int x = job_add(t, 1, 3, 0, 1, 10, UINT16), y = job_add(t, 1, 4, 0, 1, 25, UINT16);
    assert(job_next(t, 0) == x); t[x].due = 10; assert(job_next(t, 0) == y); t[y].due = 25;
    assert(job_next(t, 9) < 0 && job_next(t, 10) == x && job_next(t, 25) == x);
    t[x].due = 0xfffffff0u; t[y].due = 0xfffffffeu;
    assert(job_next(t, 0xfffffff5u) == x && job_next(t, 0xffffffffu) == x && job_next(t, 1) == x);
    assert(job_next(t, 0xffffffe0u) < 0);

    /* grouping: neighbours merge into one read, other slave/function/far address do not */
    memset(t, 0, sizeof t);
    int p0 = job_add(t, 1, 3, 100, 2, 50, FLOAT32), p1 = job_add(t, 1, 3, 102, 2, 50, UINT32), p2 = job_add(t, 1, 3, 105, 1, 50, UINT16);
    int q0 = job_add(t, 2, 3, 100, 2, 50, FLOAT32), q1 = job_add(t, 1, 4, 100, 2, 50, FLOAT32), q2 = job_add(t, 1, 3, 400, 2, 50, FLOAT32);
    int q3 = job_add(t, 1, 3, 90, 2, 50, UINT32);
    u16 idx[GROUP_MAX]; u16 s, c;
    int g = job_group(t, p0, 7, idx, &s, &c, 1);
    assert(g == 4 && s == 90 && c == 16 && t[p0].due == 57 && t[p1].due == 57 && t[p2].due == 57 && t[q3].due == 57);
    assert(t[q0].due == 0 && t[q1].due == 0 && t[q2].due == 0);
    assert(job_next(t, 7) >= 0 && job_group(t, q2, 7, idx, &s, &c, 1) == 1 && s == 400 && c == 2);
    /* not yet due members are left alone */
    memset(t, 0, sizeof t); p0 = job_add(t, 1, 3, 0, 1, 10, UINT16); p1 = job_add(t, 1, 3, 1, 1, 10, UINT16); t[p1].due = 100;
    assert(job_group(t, p0, 5, idx, &s, &c, 1) == 1 && s == 0 && c == 1);
    /* span limit */
    memset(t, 0, sizeof t); p0 = job_add(t, 1, 3, 0, 100, 10, UINT16); p1 = job_add(t, 1, 3, 100, 50, 10, UINT16);
    assert(job_group(t, p0, 0, idx, &s, &c, 1) == 1 && c == 100);

    /* storing values from a merged read: registers 100.. = 3f80 0000 | 00 00 00 2a | 1234 */
    memset(t, 0, sizeof t);
    int vf = job_add(t, 1, 3, 100, 2, 1, FLOAT32), vu = job_add(t, 1, 3, 102, 2, 1, UINT32), vs = job_add(t, 1, 3, 104, 1, 1, INT16);
    u8 reg[10] = {0x3f, 0x80, 0, 0, 0, 0, 0, 0x2a, 0xff, 0xfe};
    job_store(t, vf, 100, reg, 10); job_store(t, vu, 100, reg, 10); job_store(t, vs, 100, reg, 10);
    float fv; memcpy(&fv, t[vf].val, 4); u32 uv; memcpy(&uv, t[vu].val, 4); short sv; memcpy(&sv, t[vs].val, 2);
    assert(fv == 1.0f && uv == 42 && sv == -2 && t[vf].ok && t[vs].ok);
    int v8 = job_add(t, 1, 3, 100, 4, 1, UINT64); job_store(t, v8, 100, reg, 10);
    unsigned long long u64; memcpy(&u64, t[v8].val, 8); assert(u64 == 0x3f8000000000002aull);
    job_store(t, vs, 100, reg, 3);                                    /* data too short: value unchanged */
    memcpy(&sv, t[vs].val, 2); assert(sv == -2);
    int cb = job_add(t, 1, 1, 12, 1, 1, UINT8); u8 coil[2] = {0x10, 0x00}; job_store(t, cb, 8, coil, 2);
    assert(t[cb].val[0] == 1 && t[cb].ok);

    /* USR packet: '#' 'f' len | type,value... | flip | crc | CR LF */
    memset(t, 0, sizeof t);
    int k1 = job_add(t, 1, 3, 0, 1, 1, UINT16), k2 = job_add(t, 1, 3, 1, 2, 1, FLOAT32);
    d[0] = 0x12; d[1] = 0x34; job_store(t, k1, 0, d, 2);
    u8 fl[4] = {0x3f, 0x80, 0, 0}; job_store(t, k2, 1, fl, 4);
    u8 pk[PACK_MAX]; n = job_pack(t, 1, 0x01020304, pk, -1);
    assert(n == 5 + 14 + 1 + 8 + 2 + 2 && pk[0] == '#' && pk[1] == 0 && pk[2] == 'f' && pk[3] == 14 && pk[4] == 0);
    assert(pk[5] == UINT16 && pk[6] == 1 && pk[7] == 1 && pk[8] == 0 && pk[9] == 0x34 && pk[10] == 0x12);
    assert(pk[11] == FLOAT32 && pk[12] == 1 && pk[13] == 2 && pk[14] == 0 && pk[15] == 0 && pk[18] == 0x3f);
    assert(pk[19] == 1 && pk[20] == 4 && pk[23] == 1 && pk[24] == 0);
    assert(mb_crc(pk, n - 2) == 0 && pk[n - 2] == '\r' && pk[n - 1] == '\n');
    memset(t, 0, sizeof t); n = job_pack(t, 0, 0, pk, -1); assert(n == 5 + 1 + 8 + 2 + 2 && pk[3] == 0);
    /* Copy Registers From (job_copy_dev): a whole device again for other slaves; followers keep the source's register id */
    memset(t, 0, sizeof t);
    int m0 = job_add(t, 1, 3, 100, 2, 10, FLOAT32), m1 = job_add(t, 1, 4, 200, 1, 20, UINT16), mw = job_add(t, 1, 6, 5, 1, 0, UINT16);
    assert(m0 == 0 && m1 == 1 && mw == 2);
    assert(job_copy_dev(t, 0, 3, 2, -1) == 2);                       /* two reads copied, the write is left out */
    assert(t[3].slave == 2 && t[3].func == 3 && t[3].addr == 100 && t[3].dtype == FLOAT32 && t[3].interval == 10 && t[3].src == 1);
    assert(t[4].slave == 2 && t[4].func == 4 && t[4].addr == 200 && t[4].interval == 20 && t[4].src == 2 && !t[5].used);
    assert(job_copy_dev(t, 0, 3, 3, 50) == 2 && t[5].interval == 50 && t[6].interval == 50 && t[5].src == 1);
    assert(job_copy_dev(t, 0, 3, 1, -1) < 0 && job_copy_dev(t, 0, 3, 0, -1) < 0 && job_copy_dev(t, 0, 3, 248, -1) < 0);   /* the same unit id as the source; not a unit id */
    assert(job_copy_dev(t, 0, 3, 2, -1) < 0);                        /* slave 2 follows already */
    assert(job_copy_dev(t, 3, 2, 4, -1) < 0);                        /* a follower cannot be followed (no chains) */
    assert(job_copy_dev(t, 2, 1, 4, -1) < 0 && job_copy_dev(t, 0, 0, 4, -1) < 0 && job_copy_dev(t, -1, 2, 4, -1) < 0 && job_copy_dev(t, 190, 20, 4, -1) < 0);
    {   /* the packet: same register id, other unit id, own value; the source's values are not touched */
        u8 v1[4] = {0x3f, 0x80, 0, 0}, v2[4] = {0x40, 0, 0, 0};
        job_store(t, 0, 100, v1, 4); job_store(t, 3, 100, v2, 4);
        u8 pk[PACK_MAX]; int n = job_pack(t, 0, 0, pk, -1);
        assert(pk[5] == FLOAT32 && pk[6] == 1 && pk[7] == 1 && pk[8] == 0 && pk[11] == 0x80 && pk[12] == 0x3f);   /* job 0: unit 1, register id 1, value 1.0 (little-endian) */
        int o = 5 + 8 + 6;                                             /* job 1 is a UINT16 read with no value yet: 6 bytes; then the first follower */
        assert(pk[o] == FLOAT32 && pk[o + 1] == 2 && pk[o + 2] == 1 && pk[o + 3] == 0 && pk[o + 6] == 0 && pk[o + 7] == 0x40);   /* follower job 3: unit 2, register id 1, value 2.0 */
        o += 8;                                                        /* job 4 (follows job 1): unit 2, register id 2 */
        assert(pk[o] == UINT16 && pk[o + 1] == 2 && pk[o + 2] == 2 && pk[o + 3] == 0);
        (void)n;
        n = job_pack(t, 0, 0, pk, 3); assert(pk[5] == FLOAT32 && pk[6] == 2 && pk[7] == 1 && pk[8] == 0);   /* a live packet of one follower job */
    }
    {   /* a table with no room: nothing is added (all or nothing) */
        memset(t, 0, sizeof t);
        for (int i = 0; i < JOBS_MAX - 1; i++) assert(job_add(t, 1, 3, i, 1, 10, UINT16) == i);
        assert(job_copy_dev(t, 0, 2, 2, -1) < 0 && !t[JOBS_MAX - 1].used);
        assert(job_copy_dev(t, 0, 1, 2, -1) == 1 && t[JOBS_MAX - 1].used && t[JOBS_MAX - 1].src == 1);
    }
    puts("jobs test OK");
}
