/* Poll thread on the PC with stubbed firmware calls. */
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#define HOST
#define __attribute__(x)
#include "join.h"
static struct ram ram;
#define RAM (&ram)
static unsigned limit = 20, ticks, delayed, nseen, last = 1, seen[64]; static jmp_buf out; static int sent, blocked; static const char *hb = "dbg";
static const char *mode = "WPA3MIX";
static void cfg_get(const char *k, char *v) { strcpy(v, !strcmp(k, "HEARTBTM") ? "10" : !strcmp(k, "HEARTBEN") ? hb : mode); }
#define fw_strcmp strcmp
static void thread_delay(u32 t, u32 h) { delayed += t; if (++ticks == 100) { ram.log[1] = 0x5ae1; ram.log[2] = 0x600d; ram.wr = 3; } if (ticks > limit) longjmp(out, 1); }
static int mutex_lock(void *m) { return 1; }
static void mutex_unlock(void *m) {}
static u32 magic = 0x58495033, port = 1;
#define XIP_MAGICW magic
static void uart_write(u32 h, const u8 *p, int n) { unsigned a = p[2] << 8 | p[3]; if (a != last && nseen < 64) seen[nseen++] = a; last = a; sent++; }
#define DATA_UART port
#define UART_MUTEX 0
#define TX_BLOCKED blocked
static int beats;
void stock_heartbeat(void) { beats++; }
#include "init.c"
#define flash_init poll_init
#include "poll_join.c"
static void run(void) { ticks = sent = delayed = nseen = 0; last = 1; memset(&ram, 0, sizeof ram); if (!setjmp(out)) poll_thread(0); }
int main(void)
{
    run(); assert(sent && ram.enabled && delayed >= 500 && delayed < 600);
    limit = 200;
    run(); assert(ram.enabled == 1 && nseen == 3 && seen[0] == 0x5ae0 && seen[1] == 0x5ae1 && seen[2] == 0x600d);
    magic = 0; run(); assert(!ram.enabled && !sent);
    magic = 0x58495033; hb = "off"; run(); assert(!sent && ram.enabled);
    hb = "dbg"; mode = "WPA2PSK"; run(); assert(sent && !ram.enabled && ram.scan && !beats);
    hb = "on"; run(); assert(!sent && beats == 1);
    puts("poll test OK");
}
