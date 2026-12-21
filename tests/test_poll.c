/* Poll thread on the PC with stubbed firmware calls: waits, reads the settings, hands over to the Modbus block. */
#include <assert.h>
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#define HOST
#define __attribute__(x)
#include "join.h"
static struct ram ram;
#define RAM (&ram)
static unsigned limit = 20, ticks, delayed, handed, handed_ticks; static jmp_buf out; static const char *hb = "off", *mp = "on";
static const char *mode = "WPA3MIX";
static void *fw_malloc(u32 n) { static char b[4096]; return b; }
static void cfg_get(const char *k, char *v) { strcpy(v, !strcmp(k, "M2M_MODPOLLT") ? "10 1,3,0,1,5" : !strcmp(k, "M2M_MODPOLL") ? mp : !strcmp(k, "HEARTBEN") ? hb : mode); }
#define fw_strcmp strcmp
static void thread_delay(u32 t, u32 h) { delayed += t; if (++ticks > limit) longjmp(out, 1); }
static u32 magic = 0x58495033, mb_magic = 0x4d425553, port = 1;
#define XIP_MAGICW magic
#define MB_MAGICW mb_magic
static void mb_run(u32 t) { handed++; handed_ticks = t; longjmp(out, 1); }
#define MB_RUN mb_run
#define DATA_UART port
static int beats;
void stock_heartbeat(void) { beats++; }
static const u8 jimg_10ms[16] = {'J', 'B', 'I', 'N', 0, 0, 0, 0, 10, 0};   /* header of a job image with a 10 ms interval */
#define JIMG_ADDR jimg_10ms
#include "init.c"
#define flash_init poll_init
#include "poll_join.c"
static void run(void) { ticks = delayed = handed = 0; memset(&ram, 0, sizeof ram); if (!setjmp(out)) poll_thread(0); }
int main(void)
{
    run(); assert(handed == 1 && handed_ticks == 1 && ram.enabled && delayed == 500);   /* 10 ms interval = 1 tick, after the 5 s wait */
    port = 0; run(); assert(!handed && delayed == 2100); port = 1;                       /* no data UART yet: keeps waiting */
    magic = 0; run(); assert(!ram.enabled && !handed);                                  /* no flash code: idle */
    magic = 0x58495033; mb_magic = 0; run(); assert(!handed && ram.enabled);            /* no Modbus block: idle */
    mb_magic = 0x4d425553; mp = "off"; run(); assert(handed == 1 && handed_ticks == 0 && ram.enabled && !beats);   /* both off: the engine runs without polling (Power Meter reset only) */
    mp = "on"; hb = "off"; run(); assert(handed == 1 && ram.enabled && !beats);          /* Modbus without heartbeat */
    hb = "on"; run(); assert(handed == 1 && !beats);                                     /* Modbus has priority over heartbeat */
    mode = "WPA2PSK"; run(); assert(handed == 1 && !ram.enabled && ram.scan);
    mp = "off"; run(); assert(beats == 1);                                             /* heartbeat alone: the stock one (never returns on the board) */
    hb = "off"; beats = 0; run(); assert(handed == 1 && handed_ticks == 0 && !beats);
    puts("poll test OK");
}
