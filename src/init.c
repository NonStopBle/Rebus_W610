/* Read the settings once, about 5 s after polling starts. Runs from flash.
 * Enables the SAE hooks if the saved client mode is WPA3SAE or WPA3MIX (5ae0 is then reported).
 * Saved M2M_MODPOLL "on": Modbus polling, independent of the heartbeat settings; returns the default interval in
 * 10 ms ticks (the interval of the job image in flash). Otherwise HEARTBEN "on" runs the stock heartbeat
 * (never returns). Returns 0 when neither is on. */
#include "join.h"
#ifndef HOST
#define RAM ((volatile struct ram *)RAM_ADDR)
#define JIMG_ADDR ((const u8 *)0xBC1FF000)    /* the job image in its own flash sector (jobs.h) */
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
        const u8 *im = JIMG_ADDR;     /* the job image (jobs.h): "JBIN", the poll interval in ms at byte 8; the engine checks the rest */
        u32 ms = 0;
        if (im[0] == 'J' && im[1] == 'B' && im[2] == 'I' && im[3] == 'N') ms = im[8] | im[9] << 8;
        u32 ticks = (ms + 5) / 10;      /* one tick = 10 ms */
        return ticks ? ticks : 20;
    }

    cfg[0] = 0;
    cfg_get("HEARTBEN", cfg);       /* the stock heartbeat only runs when Modbus polling is off */
    if (fw_strcmp(cfg, "on") == 0)
        stock_heartbeat();
    return 0;
}
