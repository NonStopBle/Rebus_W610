/* Restored stock heartbeat on the PC with stubbed firmware calls. */
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#define HOST
#include "fw.h"
static u32 words[64]; static uintptr_t keys[64]; static int nkeys;
static u32 *slot(uintptr_t a) { for (int i = 0; i < nkeys; i++) if (keys[i] == a) return &words[i]; keys[nkeys] = a; return &words[nkeys++]; }
#define W32(a) (*slot((uintptr_t)(a)))
#define B8(a) (*(u8 *)slot((uintptr_t)(a)))
static const char *tp; static jmp_buf out; static u32 sec; static int com, net, locked, gotn; static u8 got[48];
static void cfg_get(const char *k, char *v) { strcpy(v, !strcmp(k, "HEARTBTP") ? tp : !strcmp(k, "HEARTBTM") ? "5" : "414243"); }
#define fw_strcmp strcmp
#define fw_memset memset
#define fw_strlen strlen
#define fw_strtol strtol
static void fw_hex2bin(const char *h, u8 *o, int n) { for (int i = 0; i < n; i++) sscanf(h + 2 * i, "%2hhx", o + i); }
static void thread_delay(u32 t, u32 h) { assert(!locked && t == 100); if (++sec > 20) longjmp(out, 1); }
static u32 fw_time(u32 *p) { return sec; }
static int mutex_lock(void *m) { locked++; return 1; }
static void mutex_unlock(void *m) { locked--; }
static void uart_write(u32 h, const u8 *p, int n) { com++; memcpy(got, p, n); gotn = n; }
#define DATA_UART 1
#define UART_MUTEX 0
static void fw_log(const char *s) {}
static int sock_up(u32 s) { return 1; }
static void net_send(u32 s, const u8 *d, int n) { net++; memcpy(got, d, n); gotn = n; }
static void alt_send(u32 s, const u8 *d, int n) { net++; }
static int extra_on(void) { return 0; }
static void extra_send(u32 s, const u8 *d, int n) {}
#include "beat.c"
static void reset(const char *dir) { tp = dir; sec = com = net = gotn = nkeys = locked = 0; memset(words, 0, sizeof words); }
static void run(void) { if (!setjmp(out)) stock_heartbeat(); }
int main(void)
{
    reset("COM"); run(); assert(com == 4 && !net && gotn == 3 && !memcmp(got, "ABC", 3));
    reset("COM"); W32(0x8023eb1c) = 1; run(); assert(!com);
    reset("NET"); W32(0x8023eb60) = 2; W32(0x802bb418) = 7; W32(0x802bb41c) = 8; run(); assert(net == 8 && !com && gotn == 3);
    reset("XXX"); run(); assert(!com && !net);
    puts("beat test OK");
}
