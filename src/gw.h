#pragma once
/* State of the Modbus RTU <-> Modbus TCP bridge, allocated by the engine; its address is in RAM word RXB[2] (serial ring header +8). */
struct gw {
    u32 jobs;        /* the job table (vals_page reads it) */
    u32 on;          /* 1 while the bridge runs: network data that is a Modbus TCP frame is turned into RTU on its way to the serial port */
    u32 txv;         /* a request is waiting for its reply */
    u32 txn;         /* its transaction id */
    u32 lock;        /* 1 while a page handler of uipage.c runs: one at a time, so parallel requests cannot use up the heap */
    u8 tx[300];      /* the RTU request being written */
    u8 vbuf[JOBS_MAX * 36 + 48];   /* the text of /EN/vals.html, built here instead of in a heap block per request */
};
