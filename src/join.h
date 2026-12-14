#pragma once
/* Shared between the RAM code (heartbeat region) and the SAE code in flash. */
#include "fw.h"
struct ram { u32 enabled, ctx, wr, rd; u16 log[8]; u32 sae; u32 scan; };
#define RAM_ADDR 0x8001a470u
