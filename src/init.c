/* Read the settings once, about 5 s after polling starts. Runs from flash.
 * Enables the SAE hooks if the saved client mode is WPA3SAE or WPA3MIX (5ae0 is then reported).
 * Saved M2M_MODPOLL "on": Modbus polling, independent of the heartbeat settings; returns the default interval in
 * 10 ms ticks (the number in front of the jobs in M2M_MODPOLLT). Otherwise HEARTBEN "on" runs the stock heartbeat
 * (never returns). Returns 0 when neither is on. */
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
    cfg_get("M2M_MODPOLL", cfg);    /* "Modbus Polling" of the application page: its own switch */
    if (fw_strcmp(cfg, "on") == 0) {
        char *txt = fw_malloc(CFGMAX);  /* "<ms> <jobs>": default interval, then the job list; longer than the 85-byte buffer above */
        u32 ms = 0;
        if (txt) {
            txt[0] = 0;
            cfg_get("M2M_MODPOLLT", txt);
            for (const char *p = txt; *p >= '0' && *p <= '9' && ms <= 65535; p++)
                ms = ms * 10 + (*p - '0');
        }
        u32 ticks = (ms + 5) / 10;      /* one tick = 10 ms */
        return ticks ? ticks : 20;
    }

    cfg[0] = 0;
    cfg_get("HEARTBEN", cfg);       /* the stock heartbeat only runs when Modbus polling is off */
    if (fw_strcmp(cfg, "on") == 0)
        stock_heartbeat();
    return 0;
}
