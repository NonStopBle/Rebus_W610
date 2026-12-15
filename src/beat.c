/* "Debug COM" off: the stock heartbeat thread (0x8001a00c..0x8001a498) rewritten in C, because
 * that space now holds our code. Runs from flash and never returns. */
#include "fw.h"
#ifndef HOST
#define fw_memset    FN(void *, 0x8019ef1c, void *, int, u32)
#define fw_strlen    FN(u32,  0x801ab7c0, const char *)
#define fw_strtol    FN(int,  0x801aa59c, const char *, char **, int)
#define fw_hex2bin   FN(void, 0x8005b6c0, const char *, u8 *, int)
#define fw_log       FN(void, 0x80065d58, const char *)
#define sock_up      FN(int,  0x80020738, u32)
#define net_send     FN(void, 0x80017560, u32, const u8 *, int)
#define alt_send     FN(void, 0x80017798, u32, const u8 *, int)
#define extra_on     FN(int,  0x80018ec4, void)
#define extra_send   FN(void, 0x80017618, u32, const u8 *, int)
#define W32(a)       (*(volatile u32 *)(a))
#define B8(a)        (*(volatile u8 *)(a))
#endif
#define LAST         W32(0x8024ba14)    /* stock "time of last heartbeat", seconds */
#define NET_STATE    W32(0x8023eb1c)    /* same word as TX_BLOCKED */
#define LIST_MUTEX   ((void *)0x802b8194)
#define SOCKS        0x802bb418u        /* TCP server's client sockets */

void to_net(const u8 *d, int n)
{
    mutex_lock((void *)0x802b8258);
    u32 one = W32(0x8023eab0);
    mutex_unlock((void *)0x802b8258);
    if (one == 1 && sock_up(W32(0x8023ea84)) && NET_STATE == 2)
        net_send(W32(0x8023ea84), d, n);
    if (B8(0x80265df4) == 1 && extra_on() == 1)
        extra_send(W32(0x8023eb68), d, n);

    u32 first = B8(0x802c41bc), second = B8(0x802c41bd);
    if (!first && !second) {                     /* TCP server: every client */
        mutex_lock(LIST_MUTEX);
        for (u8 i = 0; i < (int)W32(0x8023eb60); i++) {
            u32 s = W32(SOCKS + 4 * i);
            if (!s)
                continue;
            mutex_unlock(LIST_MUTEX);
            if (sock_up(s) == 1)
                net_send(W32(SOCKS + 4 * i), d, n);
            mutex_lock(LIST_MUTEX);
        }
        mutex_unlock(LIST_MUTEX);
        first = B8(0x802c41bc), second = B8(0x802c41bd);
    }
    if (first == 1 && !second) {
        u32 s = W32(0x8023eae0);
        if (s && sock_up(s) == 1 && NET_STATE == 2)
            alt_send(s, d, n);
    } else if (second == 1) {
        u32 s = W32(0x8023eac8);
        if (s && NET_STATE == 2)
            alt_send(s, d, n);
    }
}

void stock_heartbeat(void)
{
    char cfg[85];
    u8 data[48];
    int dir = 0;
    u32 now = fw_time(0);

    fw_memset(cfg, 0, sizeof cfg);
    cfg_get("HEARTBTP", cfg);
    if (!fw_strcmp(cfg, "NET")) dir = 1;
    else if (!fw_strcmp(cfg, "COM")) dir = 2;

    fw_memset(cfg, 0, sizeof cfg);
    cfg_get("HEARTBTM", cfg);
    u32 every = fw_strtol(cfg, 0, 10);           /* seconds */

    fw_memset(cfg, 0, sizeof cfg);
    cfg_get("HEARTBDT", cfg);                    /* hex text */
    int len = (fw_strlen(cfg) & 0xff) >> 1;
    fw_memset(data, '0', sizeof data);
    fw_hex2bin(cfg, data, len);

    for (;;) {
        thread_delay(100, 0);                    /* 1 s */
        if (dir == 2) {
            if (NET_STATE == 1) { LAST = fw_time(0); continue; }
            if (B8(0x8024b310) == 1) { LAST = fw_time(0); B8(0x8024b310) = 0; continue; }
            if ((now = fw_time(0)) < every + LAST) continue;
            mutex_lock(UART_MUTEX);
            uart_write(DATA_UART, data, len);
            mutex_unlock(UART_MUTEX);
            LAST = now;
        } else if (dir == 1) {
            if (B8(0x8024b311) == 1) { LAST = fw_time(0); B8(0x8024b311) = 0; continue; }
            if ((now = fw_time(0)) < every + LAST) continue;
            to_net(data, len);
            fw_log("Head beat\n");
            LAST = now;
        }
    }
}
