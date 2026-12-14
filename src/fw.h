#pragma once
/* Stock W610 firmware (7.03T) symbols used by our code. Found by reverse engineering. */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

#ifndef HOST
#define FN(ret, addr, ...) ((ret (*)(__VA_ARGS__))(addr))
#define cfg_get      FN(void, 0x80017228, const char *, char *)
#define fw_strcmp    FN(int,  0x801ab590, const char *, const char *)
#define thread_delay FN(void, 0x8019f4c0, u32, u32)     /* 64-bit tick count */
#define fw_time      FN(u32,  0x801acbf0, u32 *)        /* seconds */
#define mutex_lock   FN(int,  0x8019f288, void *)
#define mutex_unlock FN(void, 0x8019f280, void *)
#define uart_write   FN(void, 0x80016b4c, u32, const u8 *, int)
#define fw_printf    FN(int,  0x8019eccc, const char *, ...)
#define DATA_UART    (*(volatile u32 *)0x8023eb10)
#define UART_MUTEX   ((void *)0x802c47e4)
#define TX_BLOCKED   (*(volatile int *)0x8023eb1c)      /* stock skips sending when 1 */
#endif
