/* Connection Monitor: bytes and peers of the Socket A / Socket B links, for the /EN/vals.html "C" lines.
 * The stock firmware keeps no byte counters and forgets the address of an accepted TCP client (only its port stays), so six stock functions are
 * hooked at their first two instructions (see cm_dispatch in modbus_entry.S):
 *   1 m2m_net_read 0x80017504   2 m2m_net_write 0x80017560   3 send on Socket B 0x80017618   4 send on Socket A 0x80017798
 *   5 recv (UDP) 0x80017858     6 accept 0x80029ba0 (listening_thread: returns the new client's file descriptor, a1 = sockaddr_in)
 * The stock function runs unchanged; cm_hook runs after it with its result. Counters are plain words indexed by file descriptor in struct gw
 * (a lost update on a race only makes a count a few bytes short). Which descriptor belongs to which socket is told by the page handler. */
#include "fw.h"
#include "jobs.h"
#include "gw.h"
#ifndef HOST
void cm_hook(u32 id, u32 fd, int res, const u8 *sa)
{
    struct gw *g = (struct gw *)(unsigned long)RXB[2];
    if (!g) return;
    struct cmon *c = &g->cm;
    if (id == 6) {                                  /* accept: the new client starts at zero */
        fd = res;
        if ((int)fd < 0 || fd >= CM_FD) return;
        c->rx[fd] = c->tx[fd] = 0;
        c->ip[fd] = *(const u32 *)(sa + 4);
        c->port[fd] = *(const u16 *)(sa + 2);
        c->t0[fd] = fw_time(0) + 1;
        return;
    }
    if (fd >= CM_FD || res <= 0) return;
    if (id == 1 || id == 5) c->rx[fd] += res; else c->tx[fd] += res;
}
#endif
