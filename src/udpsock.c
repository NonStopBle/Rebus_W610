/* Socket A UDP server: the two hooks on the stock code and the once-a-second settings check (rules in udpacl.c).
 *  udp_recv replaces the "jal recvfrom" at 0x800201b8 of the receive thread (entered through stub_udprx, word 5 of the Modbus block). The stock call writes the
 *    sender of each datagram into the reply address 0x802baf98; here the datagram is read with a local address, and only an allowed sender is passed on
 *    (its address is copied to the stock reply address, so the stock code still sees a valid last sender). Others and the leave payload are read again.
 *  udp_send replaces the "jal sendto" at 0x800177f4 of the send function 0x80017798 (stub_udptx, word 7): one sendto to every allowed client.
 *  Both only act while Socket A is a UDP server (flag 0x802c41bd, its socket 0x8023eac8) and a setting was read; otherwise the stock call runs unchanged. */
#include "join.h"
#include "jobs.h"
#include "gw.h"
#ifndef HOST
#define recvfrom_stock FN(int, 0x8014f944, u32, u8 *, u32, u32, u8 *, u32 *)
#define sendto_stock   FN(int, 0x8014f7f8, u32, const u8 *, u32, u32, const u8 *, u32)
#define UDP_SERVER     (*(volatile u8 *)0x802c41bd)
#define SOCK_A         (*(volatile u32 *)0x8023eac8)
static struct acl *mine(u32 s)
{
    struct gw *g = (struct gw *)(unsigned long)RXB[2];
    return g && g->acl.ok && UDP_SERVER == 1 && s == SOCK_A ? &g->acl : 0;
}
int udp_recv(u32 s, u8 *b, u32 n, u32 fl, u8 *from, u32 *flen)
{
    struct acl *a = mine(s);
    if (!a) return recvfrom_stock(s, b, n, fl, from, flen);
    for (;;) {
        u8 sa[32]; u32 l = 32;
        int r = recvfrom_stock(s, b, n, fl, sa, &l);
        if (r <= 0) return r;
        if (acl_rx(a, *(const u32 *)(sa + 4), *(const u16 *)(sa + 2), b, r, fw_time(0) + 1)) {
            for (int i = 0; i < 32; i++) from[i] = sa[i];
            *flen = l;
            return r;
        }
    }
}
int udp_send(u32 s, const u8 *b, u32 n, u32 fl, const u8 *dest, u32 dl)
{
    struct acl *a = mine(s);
    if (!a) return sendto_stock(s, b, n, fl, dest, dl);
    u32 ip[ACL_MAX]; u16 po[ACL_MAX];
    int k = acl_targets(a, ip, po);
    u8 sa[32];
    for (int i = 0; i < 32; i++) sa[i] = dest[i];
    for (int i = 0; i < k; i++) {
        *(u16 *)(sa + 2) = po[i]; *(u32 *)(sa + 4) = ip[i];
        int r = sendto_stock(s, b, n, fl, sa, 32);
        if (r > 0) acl_sent(a, ip[i], r);
    }
    return n;                                   /* nobody to send to is not an error for the stock loop */
}
static u32 num(const char *s) { u32 v = 0; while (*s >= '0' && *s <= '9') v = v * 10 + *s++ - '0'; return v; }
void acl_tick(struct gw *g)                     /* about once a second */
{
    if (!g) return;
    char *buf = g->tbuf;
    buf[0] = 0; cfg_get("M2M_REMOTE_HRTPAT", buf);
    char p[16]; p[0] = 0; cfg_get("M2M_NET_PORT", p);
    u32 port = num(p);
    char *semi = buf; while (*semi && *semi != ';') semi++;       /* "<text>;<seq*256+slot>": the KICK request follows the text in the same key */
    u32 kick = 0; if (*semi) { *semi = 0; kick = num(semi + 1); }
    acl_set(&g->acl, buf, (u16)((port & 255) << 8 | (port >> 8 & 255)));
    acl_kick(&g->acl, kick);
}
#endif
