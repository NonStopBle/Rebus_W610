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
 *   I,<ip>                     the address the Wi-Fi client (apcli0) really has now (the DHCP lease or the static one); the line is missing while there is none
 *   V,<version>                the firmware version, 7.03T.<build> as the stock pages show it
 *   D,<age s>,<name|mac|fw|lat|lon|port|ip>   one per Discovery peer heard in the last 60 s (disc.c)
 *   U,<s>                      seconds since the engine started (about the uptime)
 *   C,<kind>,<fd>,<ip>,<port>,<rx>,<tx>,<age>   Connection Monitor (conmon.c): kind s = an accepted client of the Socket A TCP server (ip and port of the peer, age in s),
 *                              a = the descriptor Socket A uses as TCP client or UDP, b = Socket B (ip, port and age 0: the page knows them from the settings);
 *                              rx and tx = bytes since the accept (s) or since the engine started (a, b)
 *   A,<text>                   UDP server access control, the saved setting (see udpacl.c); only while the engine runs
 *   Q,<slot>,<ip>,<port>,<rx>,<tx>,<age s>,<revoked>   one per client slot of it (port 0 = not heard yet); KICK = append ";seq*256+slot" to the access control text
 *   P                          the saved job text is not the one running (Live apply is blocked, or the change needs a restart); gone after any restart
 *   E                          the engine is not running (no job saved, or polling off)
 *   R,<seq>,<unit>,<result>    last Power Meter reset: result 0 = running, 1 = done, 2 = no reply, 3 = refused, 4 = write not confirmed
 *   J,<id>,<unit>,<type>,<ok>,<hex>   one per read job: id = job index + 1 (the register id in the packet), the value as bytes in
 *                              little-endian order (the packet bytes), ok = 1 once a read worked */
#define get_ifip FN(int, 0x8003b118, const char *, char *)      /* interface name -> dotted IP text, 0 = ok (as in disc.c) */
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
    const struct mtab *t = g ? (const struct mtab *)g->jobs : 0;
    u32 r = RXB[3];
    u32 *lk = lock_take();
    u8 *b = g ? ((struct gw *)g)->vbuf : fw_alloc(VBUF_SZ(0)), *p = b;
    if (!b) { lock_free(lk); return; }
    *p++ = 'M'; *p++ = ',';
    p = mac_hex(p);
    *p++ = '\n';
    *p++ = 'V'; *p++ = ',';                       /* the firmware version the stock pages show: label "7.03T" + "." + build, strings of the stock data */
    p = fw_ver(p);
    *p++ = '\n';
    {
        char t[85]; t[0] = 0;
        if (get_ifip("apcli0", t) == 0 && t[0] >= '1' && t[0] <= '9') {     /* "0.0.0.0" = no lease yet */
            *p++ = 'I'; *p++ = ',';
            for (int k = 0; t[k] && k < 15; k++) *p++ = t[k];
            *p++ = '\n';
        }
    }
    for (int i = 0; g && i < PEERS; i++) {          /* Discovery peers seen in the last 60 s */
        const struct peer *q = &g->peer[i]; u32 age = fw_time(0) + 1 - q->t;
        if (!q->t || age > 60) continue;
        *p++ = 'D'; *p++ = ','; p = num(p, age); *p++ = ',';
        for (u32 k = 13; k < q->n; k++) *p++ = q->s[k];
        *p++ = '\n';
    }
    if (g) {
        const u32 *cnt = (const u32 *)0x8023eb60, *fds = (const u32 *)0x802bb418;    /* the stock client table of the Socket A server: count, descriptors */
        int n = (int)*cnt > 24 ? 24 : (int)*cnt;
        for (int i = -2; i < n; i++) {
            u32 fd = i >= 0 ? fds[i] : i == -2 ? *(const u32 *)0x8023eac8 : *(const u32 *)0x8023eb68;
            if (fd - 1 >= CM_FD - 1) continue;
            if (i == -1 && *(volatile u8 *)0x80265df4 != 1) continue;               /* Socket B is on */
            const u8 *ip = (const u8 *)&g->cm.ip[fd]; u32 port = g->cm.port[fd]; port = (port << 8 & 0xff00) | port >> 8;
            *p++ = 'C'; *p++ = ','; *p++ = i >= 0 ? 's' : i == -2 ? 'a' : 'b'; *p++ = ','; p = num(p, fd); *p++ = ',';
            if (i >= 0 && g->cm.ip[fd]) { for (int k = 0; k < 4; k++) { p = num(p, ip[k]); if (k < 3) *p++ = '.'; } } else *p++ = '0';
            *p++ = ','; p = num(p, i >= 0 ? port : 0); *p++ = ','; p = num(p, g->cm.rx[fd]); *p++ = ','; p = num(p, g->cm.tx[fd]);
            *p++ = ','; p = num(p, i >= 0 && g->cm.t0[fd] ? fw_time(0) + 1 - g->cm.t0[fd] : 0); *p++ = '\n';
        }
        if (g->acl.ok) {                            /* UDP server access control (udpacl.c): the saved setting, then one line per client slot */
            *p++ = 'A'; *p++ = ','; for (const char *s = g->acl.txt; *s; s++) *p++ = *s; *p++ = '\n';
            for (int i = 0; i < ACL_MAX; i++) {
                const struct aclc *c = &g->acl.c[i]; const u8 *ip = (const u8 *)&c->ip;
                if (!c->ip) continue;
                *p++ = 'Q'; *p++ = ','; p = num(p, i + 1); *p++ = ',';
                for (int k = 0; k < 4; k++) { p = num(p, ip[k]); if (k < 3) *p++ = '.'; }
                *p++ = ','; p = num(p, (c->port << 8 & 0xff00) | c->port >> 8); *p++ = ','; p = num(p, c->rx); *p++ = ','; p = num(p, c->tx);
                *p++ = ','; p = num(p, c->t ? fw_time(0) + 1 - c->t : 0); *p++ = ','; *p++ = '0' + c->rev; *p++ = '\n';
            }
        }
        *p++ = 'U'; *p++ = ','; p = num(p, g->up); *p++ = '\n';
    }
    if (!t) *p++ = 'E', *p++ = '\n';
    if (g && g->pend) *p++ = 'P', *p++ = '\n';
    if (r) {
        *p++ = 'R'; *p++ = ','; p = num(p, r >> 16 & 255); *p++ = ','; p = num(p, r >> 8 & 255); *p++ = ','; p = num(p, r & 255); *p++ = '\n';
    }
    for (int i = 0; t && i < t->nj; i++) {
        const struct mjob *j = &t->job[i]; const struct mdef *f = job_def(t, i);
        if (!j->used || !IS_READ(f->func)) continue;
        *p++ = 'J'; *p++ = ','; p = num(p, j->src ? j->src : i + 1);   /* the register id of the packet: a follower has its source's */ *p++ = ','; p = num(p, j->slave); *p++ = ','; p = num(p, f->dtype);
        *p++ = ','; *p++ = '0' + j->ok; *p++ = ',';
        const u8 *v = job_val(t, i);
        for (int k = 0; k < job_size(f->dtype); k++) { *p++ = "0123456789abcdef"[v[k] >> 4]; *p++ = "0123456789abcdef"[v[k] & 15]; }
        *p++ = '\n';
    }
    send_page(ctx, b, 0, p - b);
    if (!g) fw_free(b);
    lock_free(lk);
}
#endif
