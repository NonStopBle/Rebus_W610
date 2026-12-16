/* PC test of the UDP server access control (src/udpacl.c) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define HOST
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32;
#include "udpacl.c"
#define CHECK(c) do { if (!(c)) { printf("FAIL line %d: %s\n", __LINE__, #c); exit(1); } } while (0)
static u32 A(int a, int b, int c, int d) { return a | b << 8 | c << 16 | d << 24; }
static const u8 LV[9] = "#*!@#$%\r\n";
int main(void)
{
    static struct acl a; u32 ip[ACL_MAX]; u16 po[ACL_MAX]; const u8 d[4] = "data";
    /* Auto: everybody is taken, the 10 most recent are kept, replies go to every one */
    acl_set(&a, "", 0x3608);
    CHECK(a.mode == 0 && a.reply == 0);
    for (int i = 1; i <= 12; i++) CHECK(acl_rx(&a, A(10, 0, 0, i), 1000 + i, d, 4, i + 1));
    CHECK(acl_targets(&a, ip, po) == 10);
    CHECK(!find(&a, A(10, 0, 0, 1)) && !find(&a, A(10, 0, 0, 2)) && find(&a, A(10, 0, 0, 12)));   /* the two oldest went */
    CHECK(acl_rx(&a, A(10, 0, 0, 5), 7777, d, 4, 50) && find(&a, A(10, 0, 0, 5))->port == 7777);  /* port follows the sender */
    /* leave payload: dropped, and the slot is free */
    CHECK(acl_rx(&a, A(10, 0, 0, 5), 7777, LV, 9, 51) == 0 && !find(&a, A(10, 0, 0, 5)));
    CHECK(acl_targets(&a, ip, po) == 9);
    CHECK(acl_rx(&a, A(10, 0, 0, 6), 1, (const u8 *)"#*!@#$%\r\r", 9, 52) == 1);              /* nine bytes that are not the payload */
    /* Reply To: this device's port */
    acl_set(&a, "A,D", 0x3608);
    CHECK(a.reply == 1 && acl_targets(&a, ip, po) == 9 && po[0] == 0x3608);
    /* Specify: only the list, others dropped silently, listed ones answered even before they talk when the port is fixed */
    acl_set(&a, "S,S,172.16.6.115,172.16.6.20", 0x3608);
    CHECK(a.mode == 1 && a.reply == 0);
    CHECK(acl_targets(&a, ip, po) == 0);                                                         /* nobody has sent: no port to reply to */
    CHECK(acl_rx(&a, A(172, 16, 6, 99), 5000, d, 4, 60) == 0);
    CHECK(acl_rx(&a, A(172, 16, 6, 115), 5000, d, 4, 61) == 1);
    CHECK(acl_targets(&a, ip, po) == 1 && ip[0] == A(172, 16, 6, 115) && po[0] == 5000);
    acl_sent(&a, A(172, 16, 6, 115), 30); CHECK(find(&a, A(172, 16, 6, 115))->tx == 30 && find(&a, A(172, 16, 6, 115))->rx == 4);
    acl_set(&a, "S,D,172.16.6.115,172.16.6.20", 0x3608);                                        /* new text, same IPs: counters stay */
    CHECK(a.reply == 1 && acl_targets(&a, ip, po) == 2 && find(&a, A(172, 16, 6, 115))->rx == 4);
    /* leave in Specify: revoked, silent, until a save */
    CHECK(acl_rx(&a, A(172, 16, 6, 115), 5000, LV, 9, 70) == 0);
    CHECK(acl_rx(&a, A(172, 16, 6, 115), 5000, d, 4, 71) == 0 && acl_targets(&a, ip, po) == 1);
    acl_set(&a, "S,D,172.16.6.115", 0x3608);
    CHECK(acl_rx(&a, A(172, 16, 6, 115), 5000, d, 4, 72) == 1);
    /* KICK: a new sequence only */
    acl_kick(&a, 5 << 8 | 1);
    CHECK(acl_rx(&a, A(172, 16, 6, 115), 5000, d, 4, 73) == 0);
    acl_set(&a, "A,S", 0x3608);
    CHECK(acl_rx(&a, A(1, 2, 3, 4), 9, d, 4, 80) && acl_rx(&a, A(1, 2, 3, 5), 9, d, 4, 81));
    acl_kick(&a, 5 << 8 | 255);                                                                  /* same sequence: ignored */
    CHECK(acl_targets(&a, ip, po) == 2);
    acl_kick(&a, 6 << 8 | 255);
    CHECK(acl_targets(&a, ip, po) == 0);
    /* bad texts */
    acl_set(&a, "S,S,999.1.1.1,abc,1.2.3,5.6.7.8", 0x3608);
    CHECK(a.mode == 1 && acl_rx(&a, A(5, 6, 7, 8), 1, d, 4, 90) == 1 && acl_rx(&a, A(1, 2, 3, 4), 1, d, 4, 91) == 0);
    puts("udpacl OK");
    return 0;
}
