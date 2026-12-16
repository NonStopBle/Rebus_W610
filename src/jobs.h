#pragma once
/* Modbus job engine, same job model and packet as USR. No firmware calls, no writable statics:
 * the caller owns the table (struct mjob t[JOBS_MAX]). Tested on the PC (tests/test_jobs.c). */
#ifndef FW_H_TYPES
#ifndef u8
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32;
#endif
#endif
#define JOBS_MAX 900          /* 64 devices x 14 registers fit; the table is 28 bytes a job (25 KB), the packet 12 bytes a job */
#define GROUP_MAX 256         /* members of one merged read (idx of job_group) */
#ifndef MAX_SPAN
#define MAX_SPAN 125          /* registers in one read request (Modbus limit) */
#endif
#define MAX_GAP  8            /* registers that may lie between two jobs merged into one read */
/* USR DataType numbers */
enum { INT8, INT16, INT32, INT64, UINT8, UINT16, UINT32, UINT64, FLOAT16, FLOAT32, FLOAT64 };
enum { E_OK, E_SHORT, E_CRC, E_EXC, E_MISMATCH };

/* One value to read: slave, function (1-4), address, register count, type, interval in ticks.
 * val holds the last value as the host stores it (little-endian), the same bytes USR sends. */
struct mjob { u8 used, slave, func, dtype, ok, live; u16 src, addr, count; u32 interval, due; u8 val[8]; };
/* func 1-4 read; 5, 6, 15, 16 write (val holds the 32-bit value to write, little-endian, never sent in the packet).
 * live: the value is sent in its own packet as soon as it is read, not in the aggregated one.
 * src: 0 = the job has its own register id (index + 1); n = it follows job n - 1 ("Copy Registers From", job_copy_dev), which gives the
 * register id, so a follower sends the same register id as its source under its own unit id (the Rebus rule). */
#define IS_READ(f) ((f) >= 1 && (f) <= 4)
#define WR_REGS 8             /* most registers of one function 16 write */

static u8 job_size(u8 type)       /* bytes of the value: 1 2 4 8 for INT*, UINT*; 2 4 8 for FLOAT16/32/64 */
{
    return type < 8 ? 1 << (type & 3) : type < 11 ? 1 << (type - 7) : 0;
}
static u16 mb_crc(const u8 *p, int n)
{
    u16 c = 0xffff;
    while (n--) { c ^= *p++; for (int i = 0; i < 8; i++) c = (c & 1) ? (c >> 1) ^ 0xa001 : c >> 1; }
    return c;
}
/* Add a read job; returns its index, or -1 if the table is full or the arguments are wrong.
 * count must cover the type (2 bytes per register) for functions 3 and 4. */
static int job_add(struct mjob *t, u8 slave, u8 func, u16 addr, u16 count, u32 interval, u8 dtype)
{
    if (!count || count > MAX_SPAN || !job_size(dtype)) return -1;
    if (func == 5 || func == 6) count = 1;
    else if (func == 15 && count > 32) return -1;
    else if (func == 16 && count > WR_REGS) return -1;
    else if (!IS_READ(func) && func != 15 && func != 16) return -1;
    if (IS_READ(func) && func >= 3 && count * 2 < job_size(dtype)) return -1;
    for (int i = 0; i < JOBS_MAX; i++)
        if (!t[i].used) {
            t[i] = (struct mjob){1, slave, func, dtype, 0, 0, 0, addr, count, interval, 0, {0}};
            return i;
        }
    return -1;
}
/* "Copy registers from": same function, address, count and type as job src, another slave. */
static int job_link(struct mjob *t, int src, u8 slave, u32 interval)
{
    if (src < 0 || src >= JOBS_MAX || !t[src].used || !IS_READ(t[src].func)) return -1;
    return job_add(t, slave, t[src].func, t[src].addr, t[src].count, interval, t[src].dtype);
}
/* "Copy registers from" a whole device: every read job t[first .. first + n - 1] again for another slave. The new jobs follow the
 * source jobs (src), keep their address, count, type and, unless every >= 0 (ticks), their interval. Only a source that is not itself
 * a follower counts (no chains, as in Rebus), writes are left out. All or nothing: returns the number of jobs added, or -1 if the
 * range holds no read job, a source is a follower or has this slave id, the slave is not 1-247 or already follows it, or the table has no room for all of them. */
static int job_copy_dev(struct mjob *t, int first, int n, u8 slave, long every)
{
    int need = 0, free_ = 0;
    if (first < 0 || n < 1 || first + n > JOBS_MAX || slave < 1 || slave > 247) return -1;
    for (int k = first; k < first + n; k++) {
        if (!t[k].used || !IS_READ(t[k].func)) continue;
        if (t[k].src || t[k].slave == slave) return -1;   /* a follower of a follower, or the same unit id twice (the register id and unit id must tell the devices apart) */
        for (int i = 0; i < JOBS_MAX; i++) if (t[i].used && t[i].src == k + 1 && t[i].slave == slave) return -1;   /* this slave already follows it */
        need++;
    }
    for (int i = 0; i < JOBS_MAX; i++) free_ += !t[i].used;
    if (!need || need > free_) return -1;
    for (int k = first; k < first + n; k++) {
        if (!t[k].used || !IS_READ(t[k].func)) continue;
        int j = job_add(t, slave, t[k].func, t[k].addr, t[k].count, every < 0 ? t[k].interval : (u32)every, t[k].dtype);
        t[j].src = k + 1;
    }
    return need;
}
/* Index of the job most overdue at tick now, or -1. Does not reschedule. */
static int job_next(const struct mjob *t, u32 now)
{
    int best = -1;
    for (int i = 0; i < JOBS_MAX; i++)
        if (t[i].used && (int)(now - t[i].due) >= 0 && (best < 0 || (int)(t[i].due - t[best].due) < 0)) best = i;
    return best;
}
/* Data bytes of a write job for mb_request (d needs 2 * WR_REGS bytes): function 5 gives FF00 or 0000 for a non-zero or zero
 * value; 6 the low 16 bits; 15 the value's bits, lowest bit = first coil; 16 the value as a 32-bit number in the first
 * register(s) (one register: low 16 bits), the other registers 0. */
static void job_wdata(const struct mjob *j, u8 *d)
{
    u32 v = j->val[0] | j->val[1] << 8 | j->val[2] << 16 | (u32)j->val[3] << 24;
    for (int i = 0; i < 2 * WR_REGS; i++) d[i] = 0;
    if (j->func == 5) d[0] = v ? 0xff : 0;
    else if (j->func == 6) { d[0] = v >> 8; d[1] = v; }
    else if (j->func == 15) for (int i = 0; i < 4; i++) d[i] = v >> (8 * i);
    else if (j->count == 1) { d[0] = v >> 8; d[1] = v; }
    else { d[0] = v >> 24; d[1] = v >> 16; d[2] = v >> 8; d[3] = v; }
}
/* Build one request in f (size >= 9 + data length). func 1-4: a read; 5, 6: data = 2 bytes of value;
 * 15: data = packed coil bytes; 16: data = register bytes. Returns the frame length, 0 if unsupported. */
static int mb_request(u8 *f, u8 slave, u8 func, u16 addr, u16 count, const u8 *data)
{
    int n = 6;
    f[0] = slave; f[1] = func; f[2] = addr >> 8; f[3] = addr;
    if (func >= 1 && func <= 4) { f[4] = count >> 8; f[5] = count; }
#ifndef READ_ONLY
    else if (func == 5 || func == 6) { f[4] = data ? data[0] : 0; f[5] = data ? data[1] : 0; }
    else if (func == 15 || func == 16) {
        int bytes = func == 16 ? count * 2 : (count + 7) / 8;
        f[4] = count >> 8; f[5] = count; f[6] = bytes;
        for (int i = 0; i < bytes; i++) f[7 + i] = data ? data[i] : 0;
        n = 7 + bytes;
    }
#endif
    else return 0;
    u16 c = mb_crc(f, n); f[n] = c; f[n + 1] = c >> 8;
    return n + 2;
}
/* Length of the reply to a request of that function and count (an exception reply is 5 bytes). */
static int mb_expect(u8 func, u16 count)
{
    if (func == 1 || func == 2) return 5 + (count + 7) / 8;
    if (func == 3 || func == 4) return 5 + count * 2;
    return 8;
}
/* Check a reply of len bytes. For a read, *d / *dn return the data bytes. */
static int mb_reply(u8 slave, u8 func, u16 count, const u8 *r, int len, const u8 **d, int *dn)
{
    if (len < 5) return E_SHORT;
    if (r[0] != slave) return E_MISMATCH;
    if (r[1] == (func | 0x80)) return mb_crc(r, 3) == (r[3] | r[4] << 8) ? E_EXC : E_CRC;
    if (r[1] != func) return E_MISMATCH;
    int need = mb_expect(func, count);
    if (func <= 4 && r[2] != need - 5) return E_MISMATCH;
    if (len < need) return E_SHORT;
    if (mb_crc(r, need - 2) != (r[need - 2] | r[need - 1] << 8)) return E_CRC;
    if (func <= 4) { *d = r + 3; *dn = r[2]; }
    return E_OK;
}
/* Pick the jobs that go into one request: job i plus, if batch is set and i is a read, every other job that is due,
 * has the same slave and function (1-4), and fits in one read (gap <= MAX_GAP, span <= MAX_SPAN). Reschedules them.
 * A write, or any job with batch 0 (SINGLE mode), is a request of its own.
 * idx gets the members; returns their number, *start and *count describe the merged read. */
static int job_group(struct mjob *t, int i, u32 now, u16 *idx, u16 *start, u16 *count, int batch)
{
    int n = 0; u32 lo = t[i].addr, hi = t[i].addr + t[i].count;
    idx[n++] = i;
    for (int again = batch && IS_READ(t[i].func); again;) {
        again = 0;
        for (int k = 0; k < JOBS_MAX; k++) {
            if (n >= GROUP_MAX) break;
            if (k == i || !t[k].used || t[k].slave != t[i].slave || t[k].func != t[i].func) continue;
            if ((int)(now - t[k].due) < 0) continue;
            int in = 0; for (int m = 0; m < n; m++) if (idx[m] == k) in = 1;
            if (in) continue;
            u32 a = t[k].addr, b = a + t[k].count;
            if (a > hi + MAX_GAP || b + MAX_GAP < lo) continue;
            u32 nlo = a < lo ? a : lo, nhi = b > hi ? b : hi;
            if (nhi - nlo > MAX_SPAN) continue;
            lo = nlo; hi = nhi; idx[n++] = k; again = 1;
        }
    }
    for (int m = 0; m < n; m++) t[idx[m]].due = now + t[idx[m]].interval;
    *start = lo; *count = hi - lo;
    return n;
}
/* Store the values of job t[k] from the data of a read that started at register/coil start. */
static void job_store(struct mjob *t, int k, u16 start, const u8 *d, int dn)
{
    struct mjob *j = &t[k]; int sz = job_size(j->dtype);
    if (j->func <= 2) {
        int bit = j->addr - start;
        if ((bit >> 3) >= dn) return;
        for (int i = 0; i < 8; i++) j->val[i] = 0;
        j->val[0] = d[bit >> 3] >> (bit & 7) & 1;
    } else {
        int off = (j->addr - start) * 2;
        if (off + sz > dn) return;
        for (int i = 0; i < sz; i++) j->val[i] = d[off + sz - 1 - i];   /* big-endian wire -> little-endian */
    }
    j->ok = 1;
}
/* USR packet, byte for byte the Rebus "Aggregated Data Packet" ('f' frame, TCP/UDP, no encryption), so the Rebus Node-RED decoder reads it:
 *   '#' dec_mode(0) 'f' len(2 LE) | per job: type, unit id, register id (2 LE), value | flip | unix time (8 LE) | CRC16 (2 LE) | CR LF
 * len = bytes of the records. Register id = job index + 1 (the Rebus "unique id"), for a follower (src) the id of its source job. Unix time 0 = clock not set.
 * only < 0: every used read job that is not live; otherwise only job `only`. Returns the length.
 * pdu needs PACK_MAX bytes. */
#define PACK_MAX (5 + 12 * JOBS_MAX + 1 + 8 + 4)
static int job_pack(const struct mjob *t, u8 flip, u32 now, u8 *p, int only)
{
    int n = 5, len;
    p[0] = '#'; p[1] = 0; p[2] = 'f';
    for (int i = 0; i < JOBS_MAX; i++) {
        if (only >= 0 ? i != only : (!t[i].used || !IS_READ(t[i].func) || t[i].live)) continue;
        int sz = job_size(t[i].dtype);
        int rid = t[i].src ? t[i].src : i + 1;      /* a follower sends its source's register id */
        p[n++] = t[i].dtype; p[n++] = t[i].slave; p[n++] = rid; p[n++] = rid >> 8;
        for (int b = 0; b < sz; b++) p[n++] = t[i].val[b];
    }
    len = n - 5; p[3] = len; p[4] = len >> 8;
    p[n++] = flip;
    p[n++] = now; p[n++] = now >> 8; p[n++] = now >> 16; p[n++] = now >> 24;
    p[n++] = 0; p[n++] = 0; p[n++] = 0; p[n++] = 0;
    u16 c = mb_crc(p, n); p[n++] = c; p[n++] = c >> 8;
    p[n++] = '\r'; p[n++] = '\n';
    return n;
}
