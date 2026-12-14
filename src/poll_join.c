#include "join.h"
/* poll_v5, with settings read by init.c in flash. The polled register address reports each code
 * from the ring in RAM (see join.c); 5ae0 = SAE hooks enabled. */

#ifndef XIP_MAGICW
#define XIP_MAGICW  (*(const volatile u32 *)0xbc118c00)
#ifndef flash_init
#define flash_init  ((u32 (*)(void))0x9c118c1c)
#endif
#define RAM         ((volatile struct ram *)RAM_ADDR)
#endif
#define XIP_MAGIC   0x58495033

struct job { u8 slave, func; u16 addr, count; };

static const struct job first_job[] = {
    { 1, 3, 0x0000, 1 },   /* slave 1, read 1 holding register at 0 */
};

static u16 crc16(const u8 *p, int n)
{
    u16 c = 0xffff;
    while (n--) {
        c ^= *p++;
        for (int i = 0; i < 8; i++)
            c = (c & 1) ? (c >> 1) ^ 0xa001 : c >> 1;
    }
    return c;
}

static void build(u8 f[8], const struct job *j)
{
    f[0] = j->slave;       f[1] = j->func;
    f[2] = j->addr >> 8;   f[3] = j->addr;
    f[4] = j->count >> 8;  f[5] = j->count;
    u16 c = crc16(f, 6);
    f[6] = c;              f[7] = c >> 8;
}

__attribute__((section(".entry"), noreturn))
void poll_thread(u32 arg)
{
    struct job job = first_job[0];
    u32 ticks = 0;
    (void)arg;

    while (!DATA_UART)
        thread_delay(100, 0);
    thread_delay(500, 0);     /* 10 ms ticks: 5 s */

    if (XIP_MAGICW == XIP_MAGIC)
        ticks = flash_init();     /* settings; also enables the SAE hooks */

    for (;;) {
        thread_delay(ticks ? ticks : 100, 0);
        if (!ticks || TX_BLOCKED == 1)
            continue;

        if (RAM->rd != RAM->wr) {
            if (RAM->wr - RAM->rd > 8) RAM->rd = RAM->wr - 8;
            job.addr = RAM->log[RAM->rd++ & 7];
        }

        u8 f[8];
        build(f, &job);
        mutex_lock(UART_MUTEX);
        uart_write(DATA_UART, f, sizeof f);
        mutex_unlock(UART_MUTEX);
    }
}
