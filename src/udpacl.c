/* UDP server access control of Socket A (Rebus "IP Access Control", "Reply To", the leave payload and KICK).
 * The rules are plain C (tested on the PC, tests/test_udpacl.c); the two hooks on the stock Socket A code are at the end (target only).
 *
 * Setting: the stock key M2M_REMOTE_HRTPAT (id 0x11310200; nothing in the stock code reads it) holds  <mode>,<reply>[,<ip>...]
 *   mode  A = Auto (the 10 most recent distinct client IPs are remembered and answered), S = Specify (only the listed IPs, at most 10)
 *   reply S = reply to the client's own source port, D = reply to this device's port (M2M_NET_PORT)
 *   e.g. "S,S,172.16.6.115,172.16.6.20". An empty or missing text is "A,S" (Auto, source port).
 * KICK: the page appends ";seq * 256 + slot" to the setting text (same key, M2M_REMOTE_HRTPAT); slot 255 = all, a new seq removes the slot. NOT SYS_RM_EN: the stock web server reads it (remote management enable, must be 1 or the web page is gone on the Wi-Fi side).
 * What the stock firmware does: the receive thread of Socket A writes the sender of every datagram straight into the reply address (0x802baf98), so any
 * stray packet takes over the replies, and only that one sender gets the periodic packets. Here: datagrams from a sender that is not allowed are dropped
 * (never reach the serial port), the 9-byte payload "#*!@#$%\r\n" removes the sender and is never forwarded, and every send goes to all allowed clients. */
#include "fw.h"
#include "udpacl.h"

static u32 ip_parse(const char *s, const char **end)       /* "a.b.c.d" -> the four bytes in memory order (network order), 0 = bad */
{
    u32 v = 0;
    for (int k = 0; k < 4; k++) {
        u32 n = 0; int d = 0;
        while (*s >= '0' && *s <= '9' && d < 4) { n = n * 10 + *s++ - '0'; d++; }
        if (!d || n > 255) { *end = s; return 0; }
        v |= n << (8 * k);
        if (k < 3) { if (*s != '.') { *end = s; return 0; } s++; }
    }
    *end = s;
    return v;
}
static void cp(struct aclc *d, const struct aclc *s) { u8 *x = (u8 *)d; const u8 *y = (const u8 *)s; for (u32 i = 0; i < sizeof *d; i++) x[i] = y[i]; }   /* no memcpy in the Modbus block */
static void clr(struct aclc *d) { u8 *x = (u8 *)d; for (u32 i = 0; i < sizeof *d; i++) x[i] = 0; }
static int same(const char *a, const char *b) { while (*a && *a == *b) a++, b++; return *a == *b; }
static void copy(char *d, const char *s) { int i = 0; while (s[i] && i < ACL_TXT - 1) { d[i] = s[i]; i++; } d[i] = 0; }

/* Take a new setting text. Clients that stay allowed keep their port and counters. */
void acl_set(struct acl *a, const char *txt, u16 dport)
{
    a->dport = dport;
    if (same(a->txt, txt) && a->ok) return;
    copy(a->txt, txt); a->ok = 1;
    a->mode = txt[0] == 'S'; a->reply = txt[0] && txt[1] == ',' && txt[2] == 'D';
    u32 allow[ACL_MAX]; int n = 0;
    const char *p = txt;
    for (int k = 0; k < 2 && *p; k++) { while (*p && *p != ',') p++; if (*p) p++; }
    while (*p && n < ACL_MAX) {
        const char *e; u32 v = ip_parse(p, &e);
        if (v) allow[n++] = v;
        p = e; while (*p && *p != ',') p++; if (*p) p++;
    }
    if (a->mode) {                                          /* Specify: the table is the list */
        struct aclc old[ACL_MAX];
        for (int i = 0; i < ACL_MAX; i++) cp(&old[i], &a->c[i]);
        for (int i = 0; i < ACL_MAX; i++) {
            clr(&a->c[i]);
            if (i >= n) continue;
            a->c[i].ip = allow[i];
            for (int j = 0; j < ACL_MAX; j++) if (old[j].ip == allow[i]) { cp(&a->c[i], &old[j]); a->c[i].rev = 0; }
        }
    } else {                                                /* Auto: what was learned stays, except what the old Specify list held but never talked */
        for (int i = 0; i < ACL_MAX; i++) if (a->c[i].ip && !a->c[i].t) clr(&a->c[i]);
    }
}
static struct aclc *find(struct acl *a, u32 ip)
{
    for (int i = 0; i < ACL_MAX; i++) if (a->c[i].ip == ip) return &a->c[i];
    return 0;
}
/* A datagram of len bytes from ip:port (port in network order). 1 = take it (forward to the serial port), 0 = drop it. */
int acl_rx(struct acl *a, u32 ip, u16 port, const u8 *buf, int len, u32 now)
{
    static const u8 LEAVE[9] = { '#', '*', '!', '@', '#', '$', '%', '\r', '\n' };
    struct aclc *c = find(a, ip);
    int leave = len == 9;
    for (int i = 0; leave && i < 9; i++) if (buf[i] != LEAVE[i]) leave = 0;
    if (leave) {                                            /* never forwarded; Specify: revoked until the next restart or save, Auto: the slot is freed */
        if (c) { if (a->mode) { c->rev = 1; c->port = 0; } else clr(c); }
        return 0;
    }
    if (a->mode) { if (!c || c->rev) return 0; }
    else if (!c) {                                          /* Auto: a free slot, else the least recently heard */
        c = &a->c[0];
        for (int i = 0; i < ACL_MAX; i++) { if (!a->c[i].ip) { c = &a->c[i]; break; } if (a->c[i].t < c->t) c = &a->c[i]; }
        clr(c); c->ip = ip;
    }
    c->port = port; c->t = now; c->rx += len;
    return 1;
}
/* The clients to send to: fills ip[] and port[] (network order), returns how many. */
int acl_targets(const struct acl *a, u32 *ip, u16 *port)
{
    int n = 0;
    for (int i = 0; i < ACL_MAX; i++) {
        const struct aclc *c = &a->c[i];
        if (!c->ip || c->rev) continue;
        u16 p = a->reply ? a->dport : c->port;
        if (!p) continue;                                   /* a listed IP that has not sent anything yet and no fixed port to use */
        ip[n] = c->ip; port[n] = p; n++;
    }
    return n;
}
void acl_sent(struct acl *a, u32 ip, int len) { struct aclc *c = find(a, ip); if (c) c->tx += len; }
/* KICK: the page asks for slot (1-based, 255 + 1 = all) with a new sequence number. */
void acl_kick(struct acl *a, u32 v)
{
    u32 seq = v >> 8, k = v & 255;
    if (!seq || seq == a->kseq) return;
    a->kseq = seq;
    for (int i = 0; i < ACL_MAX; i++) {
        if (k != 255 && k != (u32)i + 1) continue;           /* the byte 255 = all */
        if (a->mode) { if (a->c[i].ip) { a->c[i].rev = 1; a->c[i].port = 0; } } else clr(&a->c[i]);
    }
}
