/* Page handler of /EN/usr.html, in the flash code block. The table entry has flags 9 (the loader returns it as it is and never frees it)
 * and its page pointer (word 4) is the UI: an LZMA stream in flash with its byte length in the word before it.
 * Per request: unpack into a heap buffer, send it, free it. Stock functions as used by the stock page loader at 0x800098c0. */
#include "fw.h"
#include "jobs.h"
#include "gw.h"
#ifndef HOST
#define lz_size   FN(u32,  0x8014f540, const u8 *)                       /* unpacked size from the LZMA header */
#define lz_unpack FN(int,  0x8014f56c, u8 *, u32 *, const u8 *, u32)     /* dst, &size, src, length of src; 0 or 6 = done */
#define fw_alloc  FN(u8 *, 0x801a32e4, u32)
#define fw_free   FN(void, 0x801a3500, void *)
#define send_page FN(void, 0x8000beac, void *, const u8 *, u32, u32)     /* ctx, data, start, length */
/* One page handler at a time: the web server runs one thread per connection, and every request took heap blocks (24 KB for the UI), so a few
 * parallel requests used the heap up and the server stopped answering. The lock is a word of the engine's state (gw.lock); it is taken with
 * ll/sc, waits at most 3 s (a thread that died holding it cannot block the server for good) and is not used before the engine has started. */
static u32 *lock_take(void)
{
    struct gw *g = (struct gw *)RXB[2];
    if (!g) return 0;
    for (int n = 0; n < 300; n++) {
        u32 old, tmp;
        __asm__ volatile(".set push\n.set noreorder\n1: ll %0,0(%2)\n bnez %0,2f\n li %1,1\n sc %1,0(%2)\n beqz %1,1b\n nop\n2: .set pop"
                         : "=&r"(old), "=&r"(tmp) : "r"(&g->lock) : "memory");
        if (!old) return &g->lock;
        thread_delay(1, 0);
    }
    g->lock = 1;
    return &g->lock;
}
static void lock_free(u32 *l) { if (l) *l = 0; }
void ui_page(void *ctx, const u8 *src)
{
    u32 *lk = lock_take();
    /* The UI is stored as several LZMA pieces (about 24 KB unpacked each): [length word][stream, padded to 4 bytes] ..., ending with a length of 0.
     * One piece at a time is unpacked, sent and freed, so a page request needs 24 KB of heap, not the whole 105 KB. */
    for (u32 clen; (clen = ((const u32 *)src)[-1]) != 0; src += ((clen + 3) & ~3u) + 4) {
        u32 n = lz_size(src), sz = n;
        u8 *b = n ? fw_alloc(n) : 0;
        if (!b) { lock_free(lk); return; }
        int r = lz_unpack(b, &sz, src, clen);
        if (r == 0 || r == 6) send_page(ctx, b, 0, n);
        fw_free(b);
        if (r != 0 && r != 6) break;
    }
    lock_free(lk);
}
/* Page handler of /EN/vals.html: the engine state as text lines, read from the words the engine keeps at the serial ring (RXB).
 *   M,<12 hex>                 the Wi-Fi client MAC: the base address in the factory flash area (offset 4) + 1 (seen on the air: ...80:D1; the LAN port is ...80:D2)
 *   V,<version>                the firmware version, 7.03T.<build> as the stock pages show it
 *   D,<age s>,<name|mac|fw|lat|lon|port|ip>   one per Discovery peer heard in the last 60 s (disc.c)
 *   E                          the engine is not running (no job saved, or polling off)
 *   R,<seq>,<unit>,<result>    last Power Meter reset: result 0 = running, 1 = done, 2 = no reply, 3 = refused, 4 = write not confirmed
 *   J,<id>,<unit>,<type>,<ok>,<hex>   one per read job: id = job index + 1 (the register id in the packet), the value as bytes in
 *                              little-endian order (the packet bytes), ok = 1 once a read worked */
u8 *fw_ver(u8 *);
u8 *mac_hex(u8 *);
static u8 *num(u8 *p, u32 v)
{
    u8 t[10]; int n = 0;
    do t[n++] = '0' + v % 10; while (v /= 10);
    while (n) *p++ = t[--n];
    return p;
}
void vals_page(void *ctx, const u8 *unused)
{
    const struct gw *g = (const struct gw *)RXB[2];
    const struct mjob *t = g ? (const struct mjob *)g->jobs : 0;
    u32 r = RXB[3];
    u32 *lk = lock_take();
    u8 *b = g ? ((struct gw *)g)->vbuf : fw_alloc(VBUF_SZ), *p = b;
    if (!b) { lock_free(lk); return; }
    *p++ = 'M'; *p++ = ',';
    p = mac_hex(p);
    *p++ = '\n';
    *p++ = 'V'; *p++ = ',';                       /* the firmware version the stock pages show: label "7.03T" + "." + build, strings of the stock data */
    p = fw_ver(p);
    *p++ = '\n';
    for (int i = 0; g && i < PEERS; i++) {          /* Discovery peers seen in the last 60 s */
        const struct peer *q = &g->peer[i]; u32 age = fw_time(0) + 1 - q->t;
        if (!q->t || age > 60) continue;
        *p++ = 'D'; *p++ = ','; p = num(p, age); *p++ = ',';
        for (u32 k = 13; k < q->n; k++) *p++ = q->s[k];
        *p++ = '\n';
    }
    if (!t) *p++ = 'E', *p++ = '\n';
    if (r) {
        *p++ = 'R'; *p++ = ','; p = num(p, r >> 16 & 255); *p++ = ','; p = num(p, r >> 8 & 255); *p++ = ','; p = num(p, r & 255); *p++ = '\n';
    }
    for (int i = 0; t && i < JOBS_MAX; i++) {
        if (!t[i].used || !IS_READ(t[i].func)) continue;
        *p++ = 'J'; *p++ = ','; p = num(p, t[i].src ? t[i].src : i + 1);   /* the register id of the packet: a follower has its source's */ *p++ = ','; p = num(p, t[i].slave); *p++ = ','; p = num(p, t[i].dtype);
        *p++ = ','; *p++ = '0' + t[i].ok; *p++ = ',';
        for (int k = 0; k < job_size(t[i].dtype); k++) { *p++ = "0123456789abcdef"[t[i].val[k] >> 4]; *p++ = "0123456789abcdef"[t[i].val[k] & 15]; }
        *p++ = '\n';
    }
    send_page(ctx, b, 0, p - b);
    if (!g) fw_free(b);
    lock_free(lk);
}
#endif
