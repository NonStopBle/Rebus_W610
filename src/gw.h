#pragma once
#include "udpacl.h"
/* State of the Modbus RTU <-> Modbus TCP bridge, allocated by the engine; its address is in RAM word RXB[2] (serial ring header +8). */
#define PEERS 6
#define PEER_LEN 96
#define CM_ROWS 26          /* rows of the Connection Monitor: up to 24 accepted clients, Socket A and Socket B */
#define VBUF_FIX (80 + PEERS * (PEER_LEN + 12) + CM_ROWS * 64 + ACL_TXT + ACL_MAX * 64)
#define VBUF_SZ(jobs) ((jobs) * 36 + VBUF_FIX)     /* the text of vals.html: 36 bytes a job and the fixed lines */
struct peer { u32 t; u32 n; char s[PEER_LEN]; };   /* t = time of the last beacon + 1 (0 = free), s = the datagram */
#define CM_FD 48            /* file descriptors the Connection Monitor counts (stock sockets are small numbers) */
struct cmon {                /* per socket, indexed by its file descriptor (conmon.c) */
    u32 rx[CM_FD], tx[CM_FD];   /* bytes through the stock send / receive wrappers */
    u32 ip[CM_FD];              /* peer address of an accepted client (network order), 0 = not an accepted client */
    u32 t0[CM_FD];              /* time of the accept + 1 */
    u16 port[CM_FD];            /* peer port of an accepted client (network order) */
};
struct gw {
    u32 jobs;        /* the job table (vals_page reads it) */
    u32 on;          /* 1 while the bridge runs: network data that is a Modbus TCP frame is turned into RTU on its way to the serial port */
    u32 txv;         /* a request is waiting for its reply */
    u32 txn;         /* its transaction id */
    u32 lock;        /* 1 while a page handler of uipage.c runs: one at a time, so parallel requests cannot use up the heap */
    u8 tx[300];      /* the RTU request being written */
    u32 disc;        /* 1 when Socket B is set to port 5501: the Discovery hook (disc.c) and the beacon work */
    u32 up;          /* seconds the engine has run (about the board uptime): the web page sees from it that the board restarted, so it can drop "restart required" */
    u32 pend;        /* 1 while the saved job text differs from the one the engine runs (blocked live apply); RAM, so a power cycle clears it */
    struct cmon cm;
    char tbuf[260];  /* the setting text read by acl_tick (a stock setting is at most 255 characters) */
    struct acl acl;  /* UDP server access control of Socket A (udpacl.c) */
    struct peer peer[PEERS];
    char bc[PEER_LEN + 16];   /* our own beacon text */
    u8 *vbuf;        /* the text of /EN/vals.html, built here instead of in a heap block per request: VBUF_SZ(jobs of the table) bytes */
};
