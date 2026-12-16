/* Discovery on Socket B (stock "NET2": UDP, port 5501, broadcast address). Two parts, both in the Modbus block:
 *  - disc_recv: replaces the stock call of recv in the Socket B thread (hook at 0x80028c38, entered through stub_disc in hooks.S). It calls the stock
 *    recv; a datagram "AEI_DISC_USR|name|mac|fw|lat|lon|port|ip" goes into the peer table and the thread is told "nothing received" (-1). Other "AEI_DISC..." datagrams (beacons
 *    of other devices) are swallowed too, because the stock Socket B thread writes what it receives to the serial port. Everything
 *    else, and everything while Discovery is off (gw.disc 0), is passed on unchanged.
 *  - disc_beacon: sends our own datagram once a second (called from pm_check) through the stock extra_send on Socket B.
 * The stock recv does not tell the sender's address, so every beacon carries its own IP as the last field. */
#include "join.h"
#include "jobs.h"
#include "gw.h"
#ifndef HOST
#define recv_stock FN(int,  0x80017858, u32, u8 *, u32)
#define get_ifip   FN(int,  0x8003b118, const char *, char *)      /* interface name -> dotted IP text, 0 = ok */
#define extra_on   FN(int,  0x80018ec4, void)
#define extra_send FN(void, 0x80017618, u32, const u8 *, int)
#define SOCK_B     (*(volatile u32 *)0x8023eb68)
#define SOCKB_ON   (*(volatile u8 *)0x80265df4)
static const char PFX[] = "AEI_DISC_USR|";
static u8 *put(u8 *p, const char *s) { while (*s) *p++ = *s++; return p; }
u8 *fw_ver(u8 *p)                   /* "7.03T.07": the label and the build of the stock data (what the stock pages show) */
{
    p = put(p, (const char *)0x802181ec);
    *p++ = '.';
    for (const char *s = (const char *)0x802181f4; *s && s < (const char *)0x802181fc; s++) *p++ = *s;
    return p;
}
u8 *mac_hex(u8 *p)                  /* the Wi-Fi client MAC: base address of the factory area + 1 on the last byte (the LAN port is +2) */
{
    const volatile u8 *m = (const volatile u8 *)0xbc040004;
    for (int k = 0; k < 6; k++) { u8 c = m[k] + (k == 5); *p++ = "0123456789abcdef"[c >> 4]; *p++ = "0123456789abcdef"[c & 15]; }
    return p;
}
int disc_recv(u32 s, u8 *b, u32 len)
{
    int n = recv_stock(s, b, len);
    struct gw *g = (struct gw *)(unsigned long)RXB[2];
    if (n < 8 || !g || !g->disc) return n;
    for (int i = 0; i < 8; i++) if (b[i] != PFX[i]) return n;     /* not a Discovery datagram: unchanged */
    if (n < 20 || b[8] != '_') return -1;                           /* another vendor's beacon ("AEI_DISC|name|mac|..." of the other devices on 5501) or a short one: swallowed, else Socket B would write it to the serial port */
    for (int i = 0; i < 13; i++) if (b[i] != PFX[i]) return n;
    if (n > PEER_LEN - 1) n = PEER_LEN - 1;
    int k = 13, bars = 0;                           /* key = "AEI_DISC_USR|name|mac": up to the second bar after the prefix */
    while (k < n && !(b[k] == '|' && ++bars == 2)) k++;
    u32 now = fw_time(0) + 1;
    struct peer *p = 0, *q = g->peer;
    for (int i = 0; i < PEERS; i++, q++) {
        int same = q->t && q->n >= (u32)k;
        for (int j = 0; same && j < k; j++) if (q->s[j] != b[j]) same = 0;
        if (same) { p = q; break; }
        if (!p && (!q->t || now - q->t > 60)) p = q;     /* a free or expired slot */
    }
    if (!p) { p = g->peer; for (int i = 1; i < PEERS; i++) if (g->peer[i].t < p->t) p = &g->peer[i]; }   /* the oldest */
    p->t = 0;
    for (int i = 0; i < n; i++) p->s[i] = b[i];
    p->n = n;
    p->t = now;
    return -1;
}
void disc_beacon(struct gw *g)
{
    if (!g || !g->disc || SOCKB_ON != 1 || extra_on() != 1) return;
    char t[85];
    u8 *b = (u8 *)g->bc, *p = put(b, PFX);
    t[0] = 0; cfg_get("SYS_NAME", t);
    p = put(p, t[0] ? t : "USR-W610");
    *p++ = '|'; p = mac_hex(p);
    *p++ = '|'; p = fw_ver(p);
    p = put(p, "|0|0|80|");
    t[0] = 0;
    if (get_ifip("apcli0", t) || !t[0] || t[0] == '0') { t[0] = 0; get_ifip("eth0", t); }
    p = put(p, t);
    extra_send(SOCK_B, b, p - b);
}
#endif
