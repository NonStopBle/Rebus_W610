#pragma once
/* Modbus job engine, same job model and packet as USR. No firmware calls, no writable statics:
 * the caller owns the table (struct mtab, one block from tab_size). Tested on the PC (tests/test_jobs.c). */
#ifndef FW_H_TYPES
#ifndef u8
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32;
#endif
#endif
#define JOBS_MAX 900          /* most jobs one table holds (64 devices x 14 registers); a table is sized to its config, see tab_size */
#define DEFS_MAX 256          /* most register definitions (a follower shares the definition of its source) */
#define VALS_MAX 6144         /* most bytes of values */
#define GROUP_MAX 256         /* members of one merged read (idx of job_group) */
#ifndef MAX_SPAN
#define MAX_SPAN 125          /* registers in one read request (Modbus limit) */
#endif
#define MAX_GAP  8            /* registers that may lie between two jobs merged into one read */
/* USR DataType numbers */
enum { INT8, INT16, INT32, INT64, UINT8, UINT16, UINT32, UINT64, FLOAT16, FLOAT32, FLOAT64 };
enum { E_OK, E_SHORT, E_CRC, E_EXC, E_MISMATCH };

/* Like Rebus (modbus_job.h): what to read, the job that reads it and the value it read are three separate pools, all in one block (struct mtab).
 *   mdef  what to read: function (1-4 read; 5, 6, 15, 16 write), address, register count, type, interval in ticks. Shared: a follower
 *         ("Copy Registers From", job_copy_dev) points at the definition of its source and costs only a job and its value bytes.
 *   mjob  who reads it: slave, definition, due time, flags, and where its value lies. src: 0 = the job has its own register id (index + 1);
 *         n = it follows job n - 1, which gives the register id (the Rebus rule: same register id, own unit id).
 *   val   the last value as the host stores it (little-endian), the same bytes USR sends: job_size(type) bytes for a read, 4 for a write
 *         (the 32-bit value to write, never sent in the packet).
 * live: the value is sent in its own packet as soon as it is read, not in the aggregated one. */
struct mdef { u16 addr, count; u8 func, dtype; u16 rid; u32 interval; };   /* rid: the register id of the packet (Rebus regId), 0 = none: job index + 1 */
struct mjob { u8 slave, used, ok, live; u16 def, src, val, pad; u32 due; };
struct mtab {
    u16 jmax, dmax, vmax, nj, nd, nv;      /* capacity and use of the three pools */
    u32 full;                              /* 1 once something did not fit (the caller decides what to do) */
    struct mdef *def; u8 *val;
    struct mjob job[];                     /* jmax jobs, then dmax definitions and vmax value bytes follow in the same block */
};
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
/* The block for a table of j jobs, d definitions and v value bytes, and its start: all zero, empty. */
static u32 tab_size(int j, int d, int v) { return sizeof(struct mtab) + j * sizeof(struct mjob) + d * sizeof(struct mdef) + v; }
static void tab_reset(struct mtab *t)
{
    u8 *p = (u8 *)t->job;
    for (u32 i = 0; i < t->jmax * sizeof(struct mjob) + t->dmax * sizeof(struct mdef) + t->vmax; i++) p[i] = 0;
    t->nj = t->nd = t->nv = 0; t->full = 0;
}
static void tab_init(struct mtab *t, int j, int d, int v)
{
    t->jmax = j; t->dmax = d; t->vmax = v;
    t->def = (struct mdef *)(t->job + j); t->val = (u8 *)(t->def + d);
    tab_reset(t);
}
static u8 *job_val(const struct mtab *t, int i) { return t->val + t->job[i].val; }
static struct mdef *job_def(const struct mtab *t, int i) { return &t->def[t->job[i].def]; }
static u8 val_size(u8 func, u8 dtype) { return IS_READ(func) ? job_size(dtype) : 4; }
/* A job of definition d (an index in the pool, or -1 for a new one with these fields). Returns its index, or -1 if a pool is full. */
static int job_put(struct mtab *t, u8 slave, int d, const struct mdef *nd)
{
    const struct mdef *df = nd ? nd : &t->def[d];
    int sz = val_size(df->func, df->dtype);
    if (t->nj >= t->jmax || (nd && t->nd >= t->dmax) || t->nv + sz > t->vmax) { t->full = 1; return -1; }
    if (nd) { t->def[d = t->nd++] = *nd; }
    struct mjob *j = &t->job[t->nj];        /* the block is zero: only what is not zero is set */
    j->slave = slave; j->used = 1; j->def = d; j->val = t->nv;
    t->nv += sz;
    return t->nj++;
}
/* Add a read job; returns its index, or -1 if the table is full or the arguments are wrong.
 * count must cover the type (2 bytes per register) for functions 3 and 4. */
static int job_add(struct mtab *t, u8 slave, u8 func, u16 addr, u16 count, u32 interval, u8 dtype)
{
    if (!count || count > MAX_SPAN || !job_size(dtype)) return -1;
    if (func == 5 || func == 6) count = 1;
    else if (func == 15 && count > 32) return -1;
    else if (func == 16 && count > WR_REGS) return -1;
    else if (!IS_READ(func) && func != 15 && func != 16) return -1;
    if (IS_READ(func) && func >= 3 && count * 2 < job_size(dtype)) return -1;
    struct mdef d = {addr, count, func, dtype, 0, interval};
    return job_put(t, slave, -1, &d);
}
/* "Copy registers from": same function, address, count and type as job src, another slave. */
static int job_link(struct mtab *t, int src, u8 slave, u32 interval)
{
    if (src < 0 || src >= t->nj || !t->job[src].used || !IS_READ(job_def(t, src)->func)) return -1;
    const struct mdef *d = job_def(t, src);
    return job_add(t, slave, d->func, d->addr, d->count, interval, d->dtype);
}
/* "Copy registers from" a whole device: every read job t[first .. first + n - 1] again for another slave. The new jobs follow the
 * source jobs (src), share their definition (address, count, type) and, unless every >= 0 (ticks) differs from it, their interval. Only a source that is not itself
 * a follower counts (no chains, as in Rebus), writes are left out. All or nothing: returns the number of jobs added, or -1 if the
 * range holds no read job, a source is a follower or has this slave id, the slave is not 1-247 or already follows it, or the table has no room for all of them. */
static int job_copy_dev(struct mtab *t, int first, int n, u8 slave, long every)
{
    int need = 0, nd = 0, nv = 0;
    if (first < 0 || n < 1 || first + n > t->nj || slave < 1 || slave > 247) return -1;
    for (int k = first; k < first + n; k++) {
        const struct mjob *s = &t->job[k]; const struct mdef *d = job_def(t, k);
        if (!s->used || !IS_READ(d->func)) continue;
        if (s->src || s->slave == slave) return -1;   /* a follower of a follower, or the same unit id twice (the register id and unit id must tell the devices apart) */
        for (int i = 0; i < t->nj; i++) if (t->job[i].used && t->job[i].src == k + 1 && t->job[i].slave == slave) return -1;   /* this slave already follows it */
        need++; nv += job_size(d->dtype); nd += every >= 0 && (u32)every != d->interval;
    }
    if (!need) return -1;
    if (need > t->jmax - t->nj || nd > t->dmax - t->nd || nv > t->vmax - t->nv) { t->full = 1; return -1; }
    for (int k = first; k < first + n; k++) {
        const struct mdef *d = job_def(t, k);
        if (!t->job[k].used || !IS_READ(d->func)) continue;
        struct mdef c = *d; c.interval = every < 0 ? c.interval : (u32)every;
        int j = c.interval == d->interval ? job_put(t, slave, t->job[k].def, 0) : job_put(t, slave, -1, &c);
        t->job[j].src = k + 1;
    }
    return need;
}
/* ---- Binary jobs: the Rebus format (packJobsBinary in script.js, apply_jobs_binary in webserver.h), all integers little-endian:
 *   count u16, then per entry: batch u8, id u16, name (len u8 + bytes), interval u32 (ms)
 *   single (batch 0): device_id u16, device_name (len u8 + bytes), uid u8, fc u8, addr u16, qty u16, type u8       -> one job, register id = id
 *   batch (1):        uid u8, fc u8, start u16, qty u16, regs u16, independentPoll u8, then regs x [id u16, name, off u16, qty u16, type u8, fc u8]
 *                     -> one job per register at address start + off, register id = the id of the register, slave = uid.
 *   regs 0 and qty != 0 is a link: "Copy Registers From" the batch whose id is qty: its jobs again for this uid, same register ids, own interval.
 * Names are skipped here (the page keeps them in the blob). Entries are loaded in order, links after all the others (the source may follow its
 * follower in the blob, as in Rebus). A write, a live job or a Power Meter job has no place in this format. Returns the number of jobs, or -1 if
 * the blob is cut short; an entry the table cannot hold or that is wrong is skipped (t->full tells when it was the table). */
struct bin { const u8 *p, *e; int bad; };
static u32 bin_n(struct bin *r, int n)          /* n = 1, 2 or 4 bytes */
{
    u32 v = 0;
    if (r->p + n > r->e) { r->bad = 1; r->p = r->e; return 0; }
    for (int i = 0; i < n; i++) v |= (u32)r->p[i] << 8 * i;
    r->p += n;
    return v;
}
static void bin_str(struct bin *r) { u32 n = bin_n(r, 1); if (r->p + n > r->e) { r->bad = 1; r->p = r->e; } else r->p += n; }
/* One entry. For a batch the registers (subs) are left unread: r->p is at the first one, and bin_subs() reads or skips them. */
struct bent { u32 batch, id, ms, uid, fc, addr, qty, regs, type; };
static void bin_entry(struct bin *r, struct bent *e)
{
    e->batch = bin_n(r, 1); e->id = bin_n(r, 2); bin_str(r); e->ms = bin_n(r, 4);
    e->regs = 0;
    if (!e->batch) { bin_n(r, 2); bin_str(r); e->uid = bin_n(r, 1); e->fc = bin_n(r, 1); e->addr = bin_n(r, 2); e->qty = bin_n(r, 2); e->type = bin_n(r, 1); }
    else { e->uid = bin_n(r, 1); e->fc = bin_n(r, 1); e->addr = bin_n(r, 2); e->qty = bin_n(r, 2); e->regs = bin_n(r, 2); bin_n(r, 1); }
}
/* A link: a batch with no registers that names another batch (qty = its id). */
static int bin_islink(const struct bent *e) { return e->batch && !e->regs && e->qty; }
/* Walk the blob: pass 0 adds singles and batches, pass 1 the links (the source may come after its follower in the blob). */
static void bin_pass(struct mtab *t, const u8 *blob, int len, int pass)
{
    struct bin r = {blob, blob + len, 0};
    u32 cnt = bin_n(&r, 2);
    for (u32 ei = 0; ei < cnt && !r.bad; ei++) {
        struct bent e; u32 tk;
        bin_entry(&r, &e); tk = (e.ms + 5) / 10;
        if (r.bad) break;
        if (!e.batch) {
            if (pass == 0) { int j = job_add(t, e.uid, e.fc, e.addr, e.qty, tk, e.type); if (j >= 0) job_def(t, j)->rid = e.id; }
        } else if (bin_islink(&e)) {
            if (pass != 1) continue;
            int first = -1, n = 0;                              /* the jobs of the source batch (pass 0 marked them with its id + 1 in pad): they are next to each other */
            for (int k = 0; k < t->nj; k++) if (t->job[k].pad == e.qty + 1) { if (first < 0) first = k; n++; }
            if (n) job_copy_dev(t, first, n, e.uid, tk);
        } else {
            for (u32 g = 0; g < e.regs && !r.bad; g++) {
                u32 sid = bin_n(&r, 2); bin_str(&r);
                u32 off = bin_n(&r, 2), sq = bin_n(&r, 2), st = bin_n(&r, 1), sf = bin_n(&r, 1);
                if (pass == 0 && !r.bad) { int j = job_add(t, e.uid, sf, e.addr + off, sq, tk, st); if (j >= 0) { job_def(t, j)->rid = sid; t->job[j].pad = e.id + 1; } }
            }
        }
    }
}
static int job_load_bin(struct mtab *t, const u8 *blob, int len)
{
    bin_pass(t, blob, len, 0);
    bin_pass(t, blob, len, 1);
    return t->nj;
}
/* ---- The job image in flash (own sector, flash offset 0x1ff000, read at 0xBC1FF000): what the page uploads and the engine runs. All little-endian.
 *   0  "JBIN"   4  crc u16 (mb_crc of bytes 6 .. end)   6  seq u16 (changes with every upload)   8  ms u16 (poll interval)   10  flags u8   11  next u8 (number of extra entries)   12  bloblen u16
 *   14 the Rebus blob (bloblen bytes, see above), then next x 14 bytes: slave u8, func u8, addr u16, count u16, type u8, live u8, every u16 (ms), value u32.
 * The extra entries are the W610 additions the Rebus format has no field for: write jobs (func 5, 6, 15, 16; every 0 = once, value = what is written) and live jobs (live 1),
 * and any plain read job. Total at most JIMG_MAX bytes (the sector is 4 KB). */
#define JIMG_HDR 14
#define JIMG_EXT 14
#define JIMG_MAX 4096
enum { JF_SINGLE = 1, JF_TRANS = 2, JF_BRIDGE = 4, JF_BLOCK = 8, JF_DEBUG = 16 };   /* SINGLE (no merged reads), Transparent Package, RTU <-> TCP bridge, live apply blocked, Debug COM */
static u32 jle(const u8 *p, int n) { u32 v = 0; for (int i = 0; i < n; i++) v |= (u32)p[i] << 8 * i; return v; }
/* Length of the valid image at p (at most avail bytes readable), or 0: wrong magic, a length that does not fit, or a wrong crc (an erased or half-written sector). */
static int jimg_len(const u8 *p, int avail)
{
    if (avail < JIMG_HDR || p[0] != 'J' || p[1] != 'B' || p[2] != 'I' || p[3] != 'N') return 0;
    u32 n = JIMG_HDR + jle(p + 12, 2) + p[11] * JIMG_EXT;
    if (n > (u32)avail || n > JIMG_MAX) return 0;
    return mb_crc(p + 6, n - 6) == jle(p + 4, 2) ? (int)n : 0;
}
/* Fill the table from a valid image (jimg_len != 0): the blob, then the extra entries. Returns the number of jobs. */
static int job_load_img(struct mtab *t, const u8 *img)
{
    int bl = jle(img + 12, 2);
    job_load_bin(t, img + JIMG_HDR, bl);
    const u8 *e = img + JIMG_HDR + bl;
    for (int k = 0; k < img[11]; k++, e += JIMG_EXT) {
        int j = job_add(t, e[0], e[1], jle(e + 2, 2), jle(e + 4, 2), (jle(e + 8, 2) + 5) / 10, e[6]);
        if (j < 0) continue;
        t->job[j].live = e[7] != 0;
        if (!IS_READ(e[1])) for (int b = 0; b < 4; b++) job_val(t, j)[b] = e[10 + b];
    }
    return t->nj;
}
/* Index of the job most overdue at tick now, or -1. Does not reschedule. */
static int job_next(const struct mtab *t, u32 now)
{
    int best = -1;
    for (int i = 0; i < t->nj; i++)
        if (t->job[i].used && (int)(now - t->job[i].due) >= 0 && (best < 0 || (int)(t->job[i].due - t->job[best].due) < 0)) best = i;
    return best;
}
/* Data bytes of a write job for mb_request (d needs 2 * WR_REGS bytes): function 5 gives FF00 or 0000 for a non-zero or zero
 * value; 6 the low 16 bits; 15 the value's bits, lowest bit = first coil; 16 the value as a 32-bit number in the first
 * register(s) (one register: low 16 bits), the other registers 0. */
static void job_wdata(const struct mtab *t, int i, u8 *d)
{
    const u8 *p = job_val(t, i); const struct mdef *f = job_def(t, i);
    u32 v = p[0] | p[1] << 8 | p[2] << 16 | (u32)p[3] << 24;
    for (int k = 0; k < 2 * WR_REGS; k++) d[k] = 0;
    if (f->func == 5) d[0] = v ? 0xff : 0;
    else if (f->func == 6) { d[0] = v >> 8; d[1] = v; }
    else if (f->func == 15) for (int k = 0; k < 4; k++) d[k] = v >> (8 * k);
    else if (f->count == 1) { d[0] = v >> 8; d[1] = v; }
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
static int job_group(struct mtab *t, int i, u32 now, u16 *idx, u16 *start, u16 *count, int batch)
{
    const struct mdef *di = job_def(t, i);
    int n = 0; u32 lo = di->addr, hi = di->addr + di->count;
    idx[n++] = i;
    for (int again = batch && IS_READ(di->func); again;) {
        again = 0;
        for (int k = 0; k < t->nj; k++) {
            const struct mdef *dk = job_def(t, k);
            if (n >= GROUP_MAX) break;
            if (k == i || !t->job[k].used || t->job[k].slave != t->job[i].slave || dk->func != di->func) continue;
            if ((int)(now - t->job[k].due) < 0) continue;
            int in = 0; for (int m = 0; m < n; m++) if (idx[m] == k) in = 1;
            if (in) continue;
            u32 a = dk->addr, b = a + dk->count;
            if (a > hi + MAX_GAP || b + MAX_GAP < lo) continue;
            u32 nlo = a < lo ? a : lo, nhi = b > hi ? b : hi;
            if (nhi - nlo > MAX_SPAN) continue;
            lo = nlo; hi = nhi; idx[n++] = k; again = 1;
        }
    }
    for (int m = 0; m < n; m++) t->job[idx[m]].due = now + job_def(t, idx[m])->interval;
    *start = lo; *count = hi - lo;
    return n;
}
/* Store the values of job k from the data of a read that started at register/coil start. */
static void job_store(struct mtab *t, int k, u16 start, const u8 *d, int dn)
{
    struct mjob *j = &t->job[k]; const struct mdef *f = job_def(t, k); u8 *v = job_val(t, k); int sz = job_size(f->dtype);
    if (f->func <= 2) {
        int bit = f->addr - start;
        if ((bit >> 3) >= dn) return;
        for (int i = 0; i < sz; i++) v[i] = 0;
        v[0] = d[bit >> 3] >> (bit & 7) & 1;
    } else {
        int off = (f->addr - start) * 2;
        if (off + sz > dn) return;
        for (int i = 0; i < sz; i++) v[i] = d[off + sz - 1 - i];   /* big-endian wire -> little-endian */
    }
    j->ok = 1;
}
/* USR packet, byte for byte the Rebus "Aggregated Data Packet" ('f' frame, TCP/UDP, no encryption), so the Rebus Node-RED decoder reads it:
 *   '#' dec_mode(0) 'f' len(2 LE) | per job: type, unit id, register id (2 LE), value | flip | unix time (8 LE) | CRC16 (2 LE) | CR LF
 * len = bytes of the records. Register id = job index + 1 (the Rebus "unique id"), for a follower (src) the id of its source job. Unix time 0 = clock not set.
 * only < 0: every used read job that is not live; otherwise only job `only`. Returns the length.
 * pdu needs pack_max(t->jmax) bytes. */
#define pack_max(j) (5 + 12 * (j) + 1 + 8 + 4)
#define PACK_MAX pack_max(JOBS_MAX)
static int job_pack(const struct mtab *t, u8 flip, u32 now, u8 *p, int only)
{
    int n = 5, len;
    p[0] = '#'; p[1] = 0; p[2] = 'f';
    for (int i = 0; i < t->nj; i++) {
        const struct mjob *j = &t->job[i]; const struct mdef *f = job_def(t, i);
        if (only >= 0 ? i != only : (!j->used || !IS_READ(f->func) || j->live)) continue;
        int sz = job_size(f->dtype);
        int rid = f->rid ? f->rid : j->src ? j->src : i + 1;      /* the register id of the definition (a follower shares it); without one: the index of the source / own job + 1 */
        p[n++] = f->dtype; p[n++] = j->slave; p[n++] = rid; p[n++] = rid >> 8;
        const u8 *v = job_val(t, i);
        for (int b = 0; b < sz; b++) p[n++] = v[b];
    }
    len = n - 5; p[3] = len; p[4] = len >> 8;
    p[n++] = flip;
    p[n++] = now; p[n++] = now >> 8; p[n++] = now >> 16; p[n++] = now >> 24;
    p[n++] = 0; p[n++] = 0; p[n++] = 0; p[n++] = 0;
    u16 c = mb_crc(p, n); p[n++] = c; p[n++] = c >> 8;
    p[n++] = '\r'; p[n++] = '\n';
    return n;
}
