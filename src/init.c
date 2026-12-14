/* Read the settings once, about 5 s after polling starts. Runs from flash.
 * Enables the SAE hooks if the saved client mode is WPA3SAE or WPA3MIX (5ae0 is then reported).
 * Saved HEARTBEN: "off", "on" (stock heartbeat; never returns) or "dbg" (Debug COM on).
 * Returns the poll interval in 10 ms ticks for "dbg", else 0 (no polling). */
#include "join.h"
#ifndef HOST
#define RAM ((volatile struct ram *)RAM_ADDR)
#endif

void stock_heartbeat(void);

u32 poll_init(void)
{
    char cfg[85];
    RAM->scan = 1;                  /* site survey names SAE networks in every mode */
    cfg[0] = 0;
    cfg_get("WLN_ApCliAuthMode", cfg);
    if (cfg[0] == 'W' && cfg[1] == 'P' && cfg[2] == 'A' && cfg[3] == '3') {
        RAM->log[0] = 0x5ae0;
        RAM->wr = 1;
        RAM->enabled = 1;
    }

    cfg[0] = 0;
    cfg_get("HEARTBEN", cfg);
    if (fw_strcmp(cfg, "on") == 0)
        stock_heartbeat();
    if (fw_strcmp(cfg, "dbg") != 0)
        return 0;

    cfg[0] = 0;
    cfg_get("HEARTBTM", cfg);
    u32 ms = 0;
    for (const char *p = cfg; *p >= '0' && *p <= '9' && ms <= 65535; p++)
        ms = ms * 10 + (*p - '0');
    u32 ticks = (ms + 5) / 10;      /* one tick = 10 ms */
    return ticks ? ticks : 1;
}
