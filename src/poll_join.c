#include "join.h"
/* Poll thread (replaces the stock heartbeat function): waits for the data UART, reads the settings in
 * flash (init.c), then hands over to the Modbus engine (modbus.c, a flash block). The first job's
 * address reports each code from the ring in RAM (see join.c); 5ae0 = SAE hooks enabled. */

#ifndef XIP_MAGICW
#define XIP_MAGICW  (*(const volatile u32 *)0xbc118800)
#ifndef flash_init
#define flash_init  ((u32 (*)(void))0x9c11881c)
#endif
#define RAM         ((volatile struct ram *)RAM_ADDR)
#endif
#define XIP_MAGIC   0x58495033

#ifndef MB_MAGICW
#define MB_BASE     0x9c116800u               /* modbus block, see modbus.ld */
#define MB_MAGICW   (*(const volatile u32 *)(MB_BASE | 0x20000000))   /* uncached alias */
#define MB_RUN      ((void (*)(u32))(MB_BASE + 4))
#endif
#define MB_MAGIC    0x4d425553

__attribute__((section(".entry"), noreturn))
void poll_thread(u32 arg)
{
    u32 ticks = 0;
    (void)arg;

    while (!DATA_UART)
        thread_delay(100, 0);
    thread_delay(500, 0);     /* 10 ms ticks: 5 s */

    if (XIP_MAGICW == XIP_MAGIC)
        ticks = flash_init();     /* settings; also enables the SAE hooks */

    if (XIP_MAGICW == XIP_MAGIC && MB_MAGICW == MB_MAGIC)
        MB_RUN(ticks);            /* the Modbus engine in flash: does not return; ticks 0 = polling off, it only serves the Power Meter reset */
    for (;;)
        thread_delay(100, 0);
}
