#pragma once
/* Stock W610 firmware (7.03T) symbols used by our code. Found by reverse engineering. */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

/* The job text (M2M_MODPOLLT) is read into a heap block of CFGMAX bytes: cfg_get has no length limit, and a stock setting is
 * never longer than a few hundred bytes. The stack buffers of 85 bytes are only for the short settings. */
#define CFGMAX 600

#ifndef HOST
#define FN(ret, addr, ...) ((ret (*)(__VA_ARGS__))(addr))
#define cfg_get      FN(void, 0x80017228, const char *, char *)
#define fw_strcmp    FN(int,  0x801ab590, const char *, const char *)
#define fw_malloc    FN(void *, 0x801a32e4, u32)
#define thread_delay FN(void, 0x8019f4c0, u32, u32)     /* 64-bit tick count */
#define fw_time      FN(u32,  0x801acbf0, u32 *)        /* seconds */
#define mutex_lock   FN(int,  0x8019f288, void *)
#define mutex_unlock FN(void, 0x8019f280, void *)
#define uart_write   FN(void, 0x80016b4c, u32, const u8 *, int)
#define fw_printf    FN(int,  0x8019eccc, const char *, ...)
#define DATA_UART    (*(volatile u32 *)0x8023eb10)
#define UART_MUTEX   ((void *)0x802c47e4)
#define RXB          ((volatile u32 *)0x8001a3d8)   /* serial ring header (hooks.S): +0 tap on, +4 bytes written, +8 job table pointer, +12 Power Meter reset state, +16 ring */
#define TX_BLOCKED   (*(volatile int *)0x8023eb1c)      /* stock skips sending when 1 */
#endif
