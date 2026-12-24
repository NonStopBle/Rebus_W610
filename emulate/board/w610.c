/*
 * USR-W610 (MediaTek MT7628KN) board model for QEMU.
 *
 * Real in this model: MIPS 24KEc CPU, CP0 timer, 8 MB RAM, interrupt controller, 3 UARTs, GPIO, SPI flash
 * (a private copy, never the board), Ethernet DMA ring 0, reset.
 * Wi-Fi: the driver's DMA rings, MCU commands and 802.11 frames; the air is a socket (serial 4), see radio.py.
 * Not modelled: RF, calibration, DMA/cache timing. Every other register just remembers what was written.
 *
 * Boot follows U-Boot: check the uImage CRCs of fwA, else fwB; copy the data to its load address; jump there.
 * The unpacker in the image and the eCos kernel then run unmodified.
 *
 * serial 0,1,2 = UART lite (0xC00), UART1 (0xD00), UART2 (0xE00). serial 3 = event channel, one text line each:
 *   out:  G <data0> <data1> <dir0> <dir1>   (hex, on every change)     BOOT fwA|fwB|none    RESET <why>
 *   in:   <pin> <0|1>\n                     drives an input pin
 */
#include "qemu/osdep.h"
#include "qapi/error.h"
#include "qemu/log.h"
#include "qemu/units.h"
#include "qemu/error-report.h"
#include "exec/address-spaces.h"
#include "hw/boards.h"
#include "hw/clock.h"
#include "hw/loader.h"
#include "hw/mips/mips.h"
#include "hw/char/serial-mm.h"
#include "hw/qdev-properties.h"
#include "hw/sysbus.h"
#include "chardev/char-fe.h"
#include "net/net.h"
#include "sysemu/sysemu.h"
#include "sysemu/reset.h"
#include "sysemu/runstate.h"
#include "crypto/aes.h"
#include "cpu.h"
#include "internal.h"
#include <zlib.h>

#define FLASH_PHYS 0x1c000000
#define FLASH_SIZE (2 * MiB)
#define REG_PHYS   0x10000000
#define REG_SIZE   0x00400000
#define FWA 0x050000
#define FWB 0x150000
#define PIN_RELOAD 34

#define ETH 0x100000            /* frame engine */
#define ESW 0x110000            /* 5-port switch */
#define WL  0x300000            /* Wi-Fi MAC */
#define TRACE(...) qemu_log_mask(LOG_UNIMP, __VA_ARGS__)

#define TYPE_W610 "w610-soc"
OBJECT_DECLARE_SIMPLE_TYPE(W610State, W610)

struct W610State {
    SysBusDevice parent_obj;
    MemoryRegion io, flash;
    MIPSCPU *cpu;
    uint32_t *reg;              /* plain storage for everything not handled below */
    uint8_t *seen;              /* first-touch log of unmodelled registers */
    CharBackend ev;
    char line[32]; int llen;
    uint32_t irq_level, irq_ena;
    uint32_t gpio_out[3], gpio_in[3], gpio_dir[3];
    uint32_t last[4];
    /* SPI flash command state */
    bool wel;
    int fd;                     /* the flash file: writes by the firmware are saved */
    /* Ethernet */
    NICState *nic; NICConf conf;
    uint32_t eth_int, eth_mask;
    uint16_t phy[32][32];
    uint8_t vid;                /* port VLAN the driver uses for LAN, learned from what it sends */
    CharBackend air;
    uint8_t ab[4096]; int an;   /* air receive buffer */
    uint8_t chan;
    uint8_t txkey[128][16];
    uint64_t txpn[128];
    bool fw_up;
    uint32_t entry;
    bool reload;                /* Reload button held at power-on */
};

static void ev(W610State *s, const char *fmt, ...) G_GNUC_PRINTF(2, 3);
static void ev(W610State *s, const char *fmt, ...)
{
    char b[96]; va_list ap; int n;
    va_start(ap, fmt); n = vsnprintf(b, sizeof(b), fmt, ap); va_end(ap);
    if (qemu_chr_fe_backend_connected(&s->ev)) {
        qemu_chr_fe_write_all(&s->ev, (uint8_t *)b, n);
    }
}

/* ---- interrupts: 32 lines -> CPU IP2; Ethernet has its own CPU line IP5 */
static void irq_update(W610State *s)
{
    qemu_set_irq(s->cpu->env.irq[2], (s->irq_level & s->irq_ena) != 0);
    qemu_set_irq(s->cpu->env.irq[5], (s->eth_int & s->eth_mask) != 0);
}
static void irq_in(void *op, int n, int level)
{
    W610State *s = op;
    s->irq_level = deposit32(s->irq_level, n, 1, level);
    irq_update(s);
}

/* ---- GPIO */
static uint32_t gpio_level(W610State *s, int b)
{
    return (s->gpio_out[b] & s->gpio_dir[b]) | (s->gpio_in[b] & ~s->gpio_dir[b]);
}
static void gpio_event(W610State *s, bool force)
{
    uint32_t n[4] = { gpio_level(s, 0), gpio_level(s, 1), s->gpio_dir[0], s->gpio_dir[1] };
    if (!force && !memcmp(n, s->last, sizeof(n))) {
        return;
    }
    memcpy(s->last, n, sizeof(n));
    ev(s, "G %08x %08x %08x %08x\n", n[0], n[1], n[2], n[3]);
}
static int ev_can_read(void *op) { return 32; }
static void ev_read(void *op, const uint8_t *buf, int size)
{
    W610State *s = op;
    for (int i = 0; i < size; i++) {
        if (buf[i] != '\n') {
            if (s->llen < sizeof(s->line) - 1) {
                s->line[s->llen++] = buf[i];
            }
            continue;
        }
        unsigned pin, v;
        s->line[s->llen] = 0; s->llen = 0;
        if (sscanf(s->line, "%u %u", &pin, &v) == 2 && pin < 96) {
            s->gpio_in[pin / 32] = deposit32(s->gpio_in[pin / 32], pin % 32, 1, v != 0);
            gpio_event(s, false);
        }
    }
}

/* ---- SPI flash (GD25Q16) behind the MT7628 SPI master */
static void flash_put(W610State *s, uint32_t a, const uint8_t *d, uint32_t n)
{
    address_space_write_rom(&address_space_memory, FLASH_PHYS + a, MEMTXATTRS_UNSPECIFIED, d, n);
    if (pwrite(s->fd, d, n, a) != n) {
        error_report("w610: cannot save flash");
    }
}
static void spi_run(W610State *s, const uint8_t *tx, int ntx, uint8_t *rx, int nrx)
{
    uint8_t *f = memory_region_get_ram_ptr(&s->flash);
    uint32_t a = ntx >= 4 ? (tx[1] << 16 | tx[2] << 8 | tx[3]) & (FLASH_SIZE - 1) : 0;
    uint32_t len = 0;
    g_autofree uint8_t *ff = NULL;

    memset(rx, 0, nrx);
    if (!ntx) {
        return;
    }
    switch (tx[0]) {
    case 0x9f: { static const uint8_t id[] = { 0xc8, 0x40, 0x15 };
        memcpy(rx, id, MIN(nrx, 3)); break; }
    case 0x05: memset(rx, s->wel ? 2 : 0, nrx); break;     /* status: never busy */
    case 0x35: case 0x01: case 0x31: break;
    case 0x06: s->wel = true; break;
    case 0x04: s->wel = false; break;
    case 0x03: case 0x0b:
        for (int i = 0; i < nrx; i++) {
            rx[i] = f[(a + i) & (FLASH_SIZE - 1)];
        }
        break;
    case 0x02:
        if (s->wel && ntx > 4) {                            /* programming only clears bits, wraps in a page */
            uint8_t pg[256];
            memcpy(pg, f + (a & ~0xffu), 256);
            for (int i = 4; i < ntx; i++) {
                pg[(a + i - 4) & 0xff] &= tx[i];
            }
            flash_put(s, a & ~0xffu, pg, 256);
        }
        s->wel = false; break;
    case 0x20: len = 4 * KiB; break;
    case 0x52: len = 32 * KiB; break;
    case 0xd8: len = 64 * KiB; break;
    case 0xc7: case 0x60: len = FLASH_SIZE; a = 0; break;
    default: qemu_log_mask(LOG_UNIMP, "w610: SPI command %02x\n", tx[0]);
    }
    if (len) {
        if (s->wel) {
            ff = g_malloc(len); memset(ff, 0xff, len);
            flash_put(s, a & ~(len - 1), ff, len);
        }
        s->wel = false;
    }
}
static void spi_start(W610State *s, uint32_t trans)
{
    uint32_t *r = s->reg + 0xb00 / 4;
    uint8_t *dido = (uint8_t *)&r[2];
    uint8_t tx[40], rx[36] = { 0 };
    int ntx = 0, nrx;
    bool more = r[0x28 / 4] & 4;
    int nd;

    if (more) {                                             /* op/addr is cmd<<24 | addr, lengths in bits */
        uint32_t c = r[0x2c / 4];
        for (int i = 0; i < MIN(((c >> 24) & 0x3f) / 8, 4); i++) {
            tx[ntx++] = r[1] >> (24 - 8 * i);
        }
        nd = MIN((c & 0x1ff) / 8, 32); nrx = MIN(((c >> 12) & 0x1ff) / 8, 32);
    } else {                                                /* op/addr is addr<<8 | cmd, lengths in bytes */
        int n = trans & 0xf;
        uint8_t h[4] = { r[1], r[1] >> 24, r[1] >> 16, r[1] >> 8 };
        for (int i = 0; i < MIN(n, 4); i++) {
            tx[ntx++] = h[i];
        }
        nd = MAX(n - 4, 0); nrx = MIN((trans >> 4) & 0xf, 8);
    }
    memcpy(tx + ntx, dido, nd); ntx += nd;
    spi_run(s, tx, ntx, rx, nrx);
    if (nrx) {
        memcpy(dido, rx, nrx);
    }
}

/* ---- Ethernet DMA, ring 0 */
#define R(o) s->reg[(ETH + (o)) / 4]
static uint32_t phys(uint32_t a) { return a & 0x1fffffff; }
static void eth_tx(W610State *s)
{
    uint32_t d[4]; uint8_t pkt[4096]; int n = 0;
    if (!(R(0xa04) & 1) || !R(0x804)) {
        return;
    }
    for (int guard = 0; R(0x80c) != R(0x808) && guard < 4096; guard++) {
        uint32_t p = phys(R(0x800)) + R(0x80c) * 16;
        cpu_physical_memory_read(p, d, 16);
        uint32_t c = le32_to_cpu(d[1]), l0 = (c >> 16) & 0x3fff, l1 = c & 0x3fff;
        bool last = c & BIT(30);
        if (n + l0 <= sizeof(pkt)) {
            cpu_physical_memory_read(phys(le32_to_cpu(d[0])), pkt + n, l0); n += l0;
        }
        if (!last && l1) {
            if (n + l1 <= sizeof(pkt)) {
                cpu_physical_memory_read(phys(le32_to_cpu(d[2])), pkt + n, l1); n += l1;
            }
            last = c & BIT(14);
        }
        d[1] = cpu_to_le32(c | BIT(31));
        cpu_physical_memory_write(p + 4, &d[1], 4);
        if (last) {
            /* the switch removes the VLAN tag the driver adds to choose a port */
            if (n > 18 && pkt[12] == 0x81 && pkt[13] == 0) {
                s->vid = pkt[15];
                memmove(pkt + 12, pkt + 16, n - 16); n -= 4;
            }
            if (s->nic) {
                qemu_send_packet(qemu_get_queue(s->nic), pkt, n);
            }
            n = 0;
        }
        R(0x80c) = (R(0x80c) + 1) % R(0x804);
        s->eth_int |= BIT(0);
    }
    irq_update(s);
}
static bool eth_can_rx(NetClientState *nc)
{
    W610State *s = qemu_get_nic_opaque(nc);
    return (R(0xa04) & 4) && R(0x904) && R(0x90c) != R(0x908);
}
static ssize_t eth_rx(NetClientState *nc, const uint8_t *buf, size_t n)
{
    W610State *s = qemu_get_nic_opaque(nc);
    uint32_t d[4]; uint8_t pkt[1600];
    if (!eth_can_rx(nc)) {
        return 0;
    }
    if (n > 1518) {
        return n;
    }
    /* like the real switch: frames to the CPU port always carry the VLAN tag of the port they came from */
    size_t len = MAX(n, 60) + 4;
    memset(pkt, 0, len);
    memcpy(pkt, buf, 12); memcpy(pkt + 16, buf + 12, n - 12);
    pkt[12] = 0x81; pkt[15] = s->vid;
    uint32_t p = phys(R(0x900)) + R(0x90c) * 16;
    cpu_physical_memory_read(p, d, 16);
    cpu_physical_memory_write(phys(le32_to_cpu(d[0])), pkt, len);
    d[1] = cpu_to_le32(BIT(31) | BIT(30) | (uint32_t)len << 16);
    cpu_physical_memory_write(p + 4, &d[1], 4);
    R(0x90c) = (R(0x90c) + 1) % R(0x904);
    s->eth_int |= BIT(16);
    TRACE("eth rx %d bytes, mask %08x\n", (int)n, s->eth_mask);
    irq_update(s);
    return n;
}

/* ---- switch PHY registers over MDIO (page select in register 31 is only stored) */
static void mdio(W610State *s, uint32_t v)
{
    int phy = v & 31, r = (v >> 8) & 31;
    uint32_t *st = &s->reg[(ESW + 0xc4) / 4];
    if (v & BIT(13)) {
        if (r != 1) {
            s->phy[phy][r] = v >> 16;
        }
        *st = BIT(0);
    } else if (v & BIT(14)) {
        *st = BIT(1) | (uint32_t)s->phy[phy][r] << 16;
    }
}

/* ---- Wi-Fi MAC: DMA rings, the MCU's answers, and frames to/from the "air" (serial 4)
 *
 * Descriptor layouts are those of the mt7603/mt7628 family (Linux drivers/net/wireless/mediatek/mt76/mt7603).
 * Air link, both ways: u16 length (little endian, of what follows), u8 channel, u8 rssi (-dBm), 802.11 frame, no FCS.
 */
#define WR(o) s->reg[(WL + (o)) / 4]
#define WL_INT  0x4200
#define WL_MASK 0x4204
static void wl_irq(W610State *s)
{
    qemu_set_irq(s->cpu->env.irq[6], (WR(WL_INT) & WR(WL_MASK)) != 0);
}
/* put one packet into rx ring q (0 = frames, 1 = MCU events) */
static bool wl_rx(W610State *s, int q, const uint8_t *b, int n)
{
    uint32_t *r = &WR(0x4400 + q * 16), d[4];
    if (!r[1] || !(WR(0x4208) & 4) || r[3] == r[2]) {
        return false;                                       /* rx off or ring full: a real radio loses it too */
    }
    cpu_physical_memory_read(phys(r[0]) + r[3] * 16, d, 16);
    cpu_physical_memory_write(phys(d[0]), b, n);
    d[1] = BIT(31) | BIT(30) | n << 16;
    cpu_physical_memory_write(phys(r[0]) + r[3] * 16 + 4, &d[1], 4);
    r[3] = (r[3] + 1) % r[1];
    WR(WL_INT) |= BIT(q);
    wl_irq(s);
    return true;
}
/* command header: u16 len, u16 queue, u8 cid, u8 0xa0, u8 set, u8 seq, u8, u8 ext_cid, u8, u8 ack; then the data,
 * after 20 more reserved bytes once the MCU firmware runs */
static void wl_mcu(W610State *s, const uint8_t *c, int n)
{
    uint8_t e[2048] = { 0 };
    int pl = 8, h = s->fw_up ? 32 : 12;
    if (n < h) {
        return;
    }
    TRACE("wl mcu cid %02x ext %02x set %d seq %d len %d\n", c[4], c[9], c[6], c[7], n);
    if (c[4] == 0x02) {
        s->fw_up = true;                                    /* firmware start request */
    }
    if (c[4] == 0xed && c[9] == 0x08) {
        s->chan = c[h];
        TRACE("wl channel %d\n", s->chan);
    }
    if (!c[7]) {
        return;                                             /* seq 0: no answer wanted */
    }
    e[4] = c[4]; e[5] = c[7];
    if (c[4] == 0xed) {
        e[8] = 0; e[12] = c[9];                             /* "extended command result", status 0 */
    } else if (c[4] == 0x03) {
        e[4] = 0x02;                                        /* register access: echo address/value pairs */
        pl = MIN(n - h, 1024);
        memcpy(e + 12, c + h, pl);
    } else {
        e[4] = 0x01; pl = 4;                                /* firmware download steps: status 0 */
    }
    stw_le_p(e, 12 + pl); stw_le_p(e + 2, 0xe000);
    if (!wl_rx(s, 1, e, 12 + pl)) {
        TRACE("wl mcu answer lost\n");
    }
}
static void air_tx(W610State *s, const uint8_t *f, int n)
{
    uint8_t h[4] = { n + 2, (n + 2) >> 8, s->chan, 40 };
    if (qemu_chr_fe_backend_connected(&s->air)) {
        qemu_chr_fe_write_all(&s->air, h, 4);
        qemu_chr_fe_write_all(&s->air, f, n);
    }
}
static void wl_dump(const char *w, const uint8_t *b, int n)
{
    char h[1400]; int o = 0;
    for (int i = 0; i < MIN(n, 480); i++) {
        o += sprintf(h + o, "%s%02x", i % 4 ? "" : " ", b[i]);
    }
    TRACE("%s %d:%s\n", w, n, h);
}
/* the chip's AES-CCMP engine. h = MAC header with the Protected bit; b/n = plain or cipher text; mic = 8 bytes */
static void ccm_block(const AES_KEY *k, const uint8_t *nonce, int c, uint8_t *o)
{
    uint8_t a[16] = { 1 };
    memcpy(a + 1, nonce, 13); a[14] = c >> 8; a[15] = c;
    AES_encrypt(a, o, k);
}
static void ccmp(const uint8_t *key, const uint8_t *pn, const uint8_t *h, int hl, uint8_t *b, int n, uint8_t *mic, bool enc)
{
    AES_KEY k;
    uint8_t nonce[13], x[16] = { 0x59 }, aad[32] = { 0 }, ks[16];
    bool mgmt = !(h[0] & 0x0c), qos = (h[0] & 0x8c) == 0x88;
    int al = 22;
    AES_set_encrypt_key(key, 128, &k);
    nonce[0] = mgmt ? 0x10 : qos ? h[hl - 2] & 15 : 0;
    memcpy(nonce + 1, h + 10, 6); memcpy(nonce + 7, pn, 6);
    aad[2] = mgmt ? h[0] : h[0] & 0x8f; aad[3] = (h[1] & 0xc7) | 0x40;
    memcpy(aad + 4, h + 4, 18); aad[22] = h[22] & 15; aad[23] = 0;
    if (qos) { aad[24] = h[hl - 2] & 15; al = 24; }
    aad[1] = al;
    memcpy(x + 1, nonce, 13); x[14] = n >> 8; x[15] = n;
    AES_encrypt(x, x, &k);
    for (int i = 0; i < 32; i += 16) {
        for (int m = 0; m < 16; m++) { x[m] ^= aad[i + m]; }
        AES_encrypt(x, x, &k);
    }
    for (int i = 0; i < n; i += 16) {
        int l = MIN(16, n - i);
        ccm_block(&k, nonce, i / 16 + 1, ks);
        for (int m = 0; m < l; m++) {
            uint8_t in = b[i + m];
            b[i + m] ^= ks[m];
            x[m] ^= enc ? in : b[i + m];
        }
        AES_encrypt(x, x, &k);
    }
    ccm_block(&k, nonce, 0, ks);
    for (int m = 0; m < 8; m++) { mic[m] = x[m] ^ ks[m]; }
}
/* station table 1 holds the address of each peer, table 3 its key */
static int wl_peer(W610State *s, const uint8_t *a)
{
    for (int w = 0; w < 128; w++) {
        uint8_t *e = (uint8_t *)&WR(0x28000 + w * 32);
        if (!memcmp(e + 4, a, 4) && !memcmp(e, a + 4, 2)) {
            return w;
        }
    }
    return -1;
}
static uint8_t *wl_key(W610State *s, int w)
{
    static const uint8_t none[16];
    uint8_t *k = (uint8_t *)&WR(0x42000 + w * 64);
    return memcmp(k, none, 16) ? k : NULL;
}

static void wl_frame(W610State *s, int q, uint8_t *b, int n)
{
    uint32_t t1 = ldl_le_p(b + 4);
    int hl = ((t1 >> 8) & 31) * 2, pad = (t1 >> 16) & 7;
    wl_dump("wl tx", b, n);
    if (((t1 >> 13) & 3) != 2 || n < 32 + hl) {
        TRACE("wl tx header format %d not handled\n", (t1 >> 13) & 3);
        return;
    }
    if (pad) {                                              /* alignment bytes between header and body */
        memmove(b + 32 + hl, b + 32 + hl + pad, n - 32 - hl - pad); n -= pad;
    }
    uint8_t *f = b + 32, *key = wl_key(s, t1 & 0x7f);
    int bl = n - 32 - hl, w = t1 & 0x7f;
    if (((t1 >> 23) & 1) && key && n + 16 < 8192) {         /* "protect": the chip adds CCMP header and MIC */
        uint8_t pn[6];
        if (memcmp(s->txkey[w], key, 16)) {
            memcpy(s->txkey[w], key, 16); s->txpn[w] = 0;   /* new key: packet number starts again */
        }
        uint64_t c = ++s->txpn[w];
        for (int i = 0; i < 6; i++) { pn[i] = c >> (40 - 8 * i); }
        f[1] |= 0x40;
        memmove(f + hl + 8, f + hl, bl);
        uint8_t iv[8] = { pn[5], pn[4], 0, 0x20, pn[3], pn[2], pn[1], pn[0] };
        memcpy(f + hl, iv, 8);
        ccmp(key, pn, f, hl, f + hl + 8, bl, f + hl + 8 + bl, true);
        n += 16;
    }
    air_tx(s, f, n - 32);
}
static void wl_tx(W610State *s, int q)
{
    uint32_t *r = &WR(0x4300 + q * 16), d[4];
    uint8_t b[8192]; int n = 0;
    if (!r[1] || !(WR(0x4208) & 1)) {
        return;
    }
    for (int guard = 0; r[3] != r[2] && guard < 512; guard++) {
        uint32_t p = phys(r[0]) + r[3] * 16;
        bool last = false;
        cpu_physical_memory_read(p, d, 16);
        for (int k = 0; k < 2 && !last; k++) {
            int l = k ? d[1] & 0x3fff : (d[1] >> 16) & 0x3fff;
            if (l && n + l <= sizeof(b)) {
                cpu_physical_memory_read(phys(d[k * 2]), b + n, l); n += l;
            }
            last = d[1] & (k ? BIT(14) : BIT(30));
        }
        d[1] |= BIT(31);
        cpu_physical_memory_write(p + 4, &d[1], 4);
        r[3] = (r[3] + 1) % r[1];
        if (last) {
            if (n >= 12 && b[5] == 0xa0 && (lduw_le_p(b + 2) == 0x8000 || lduw_le_p(b + 2) == 0xc000)) {
                wl_mcu(s, b, n);
            } else if (n > 32 && q != 7) {                  /* ring 7 holds the beacon of the board's own AP */
                wl_frame(s, q, b, n);
            }
            n = 0;
        }
        WR(WL_INT) |= BIT(4 + q);
    }
    wl_irq(s);
}
/* a frame arrives from the air */
static void wl_air_rx(W610State *s, const uint8_t *m, int n)
{
    uint8_t b[2600] = { 0 };
    const uint8_t *f = m + 2;
    int fl = n - 2, hl = 24, type = (f[0] >> 2) & 3, o;
    if (fl < 24 || fl > 2300 || m[0] != s->chan) {
        return;
    }
    if (type == 2) {
        hl += ((f[1] & 3) == 3 ? 6 : 0) + ((f[0] & 0x80) ? 2 : 0);
    }
    int w = wl_peer(s, f + 10), bl = fl - hl;
    bool sec = false;
    uint8_t body[2400], iv[8] = { 0 };
    if (bl < 0) {
        return;
    }
    memcpy(body, f + hl, bl);
    if ((f[1] & 0x40) && w >= 0 && bl >= 16) {              /* decrypt; a wrong MIC is dropped by the chip */
        uint8_t mic[8], *k = wl_key(s, w);
        const uint8_t *e = f + hl;
        uint8_t pn[6] = { e[7], e[6], e[5], e[4], e[1], e[0] };
        /* unicast: the peer's key. group frames: the group key, which the driver keeps in another entry */
        for (int g = (f[4] & 1) ? 0 : w; g < ((f[4] & 1) ? 128 : w + 1) && !sec; g++) {
            if (!(k = wl_key(s, g))) { continue; }
            memcpy(body, e + 8, bl - 16);
            ccmp(k, pn, f, hl, body, bl - 16, mic, false);
            sec = !memcmp(mic, e + bl - 8, 8);
        }
        if (!sec) {
            TRACE("wl rx bad MIC or no key, fc %02x%02x\n", f[0], f[1]);
            return;
        }
        memcpy(iv, e, 8); bl -= 16;
    }
    /* RXD: 4 words, group 1 (CCMP header, 4 words), group 3 (rx vector, 6 words) for rate and signal;
     * 2 bytes of padding if the header is not a multiple of 4 */
    int off = hl & 2, rssi = MIN(220 - 2 * m[1], 255);      /* RCPI = 2 * (dBm + 110) */
    uint32_t w0 = 2u << 29 | BIT(27), w1 = (hl & 63) << 16 | s->chan << 8, w2 = BIT(31) | BIT(30) | (w >= 0 ? w : 0xff);
    w1 |= !(f[4] & 1) ? BIT(1) : f[4] == 0xff ? BIT(3) : BIT(2);
    w1 |= off ? BIT(22) : 0;
    w2 |= type != 2 ? BIT(29) : 0;
    o = 16;
    if (sec) {
        w0 |= BIT(25); w2 |= 4 << 12;                       /* cipher AES-CCMP */
        for (int i = 0; i < 6; i++) {
            b[o + i] = (uint8_t[]){ iv[7], iv[6], iv[5], iv[4], iv[1], iv[0] }[5 - i];
        }
        o += 16;
    }
    stl_le_p(b + o, 0x0b); stl_le_p(b + o + 12, rssi | rssi << 8);
    o += 24;
    memcpy(b + o, f, hl);
    memcpy(b + o + hl + off, body, bl);
    stl_le_p(b, w0 | (o + hl + off + bl)); stl_le_p(b + 4, w1); stl_le_p(b + 8, w2);
    if (!wl_rx(s, 0, b, o + hl + off + bl)) {
        TRACE("wl rx lost\n");
    }
}
static int air_can_read(void *op) { return 4096; }
static void air_read(void *op, const uint8_t *buf, int size)
{
    W610State *s = op;
    for (int i = 0; i < size; i++) {
        s->ab[s->an++] = buf[i];
        int l = s->an >= 2 ? lduw_le_p(s->ab) : 0;
        if (s->an >= 2 && (l > sizeof(s->ab) - 2 || l < 2)) {
            s->an = 0;                                      /* broken stream: drop */
        } else if (s->an >= 2 && s->an == l + 2) {
            wl_air_rx(s, s->ab + 2, l); s->an = 0;
        }
    }
}

/* ---- register window 0x10000000 */
static uint64_t io_read(void *op, hwaddr o, unsigned size)
{
    W610State *s = op;
    uint32_t v, a = o & ~3u;
    switch (a) {
    case 0x00: v = 0x3637544d; break;                       /* "MT76" */
    case 0x04: v = 0x20203832; break;                       /* "28  " */
    case 0x0c: v = 0x00010102; break;
    case 0x270: case 0x280: v = s->irq_ena; break;
    case 0x29c: v = s->irq_level & s->irq_ena; break;
    case 0x2a4: v = s->irq_level; break;
    case 0x600: case 0x604: case 0x608: v = s->gpio_dir[(a - 0x600) / 4]; break;
    case 0x620: case 0x624: case 0x628: v = gpio_level(s, (a - 0x620) / 4); break;
    case 0x301134: v = s->fw_up ? 3 : 1; break;             /* MCU: ROM ready, firmware running */
    case 0x301000: v = 0x00008a00; break;                   /* WMAC hardware / firmware version, chip id */
    case 0x301004: v = 0x00008a00; break;
    case 0x301008: v = 0x00007628; break;
    case ETH + 0xa20: v = s->eth_int; break;
    case ETH + 0xa28: v = s->eth_mask; break;
    default:
        v = s->reg[a / 4];
        if (!s->seen[a / 4] && !(a >= 0xb00 && a < 0xb40)) {
            s->seen[a / 4] = 1;
            qemu_log_mask(LOG_UNIMP, "w610: read  %08x (stored %08x) pc %08x\n", (uint32_t)(0xb0000000 + a), v,
                          (uint32_t)s->cpu->env.active_tc.PC);
        }
    }
    return extract64(v, (o & 3) * 8, size * 8);
}
static void io_write(void *op, hwaddr o, uint64_t val, unsigned size)
{
    W610State *s = op;
    uint32_t a = o & ~3u, v = val, i;
    if (size < 4) {
        v = deposit32(s->reg[a / 4], (o & 3) * 8, size * 8, val);
    }
    switch (a) {
    case 0x34:
        if (v & 1) {
            ev(s, "RESET software\n");
            qemu_system_reset_request(SHUTDOWN_CAUSE_GUEST_RESET);
        }
        s->reg[a / 4] = v; break;
    case 0x278: s->irq_ena &= ~v; irq_update(s); break;
    case 0x280: s->irq_ena |= v; irq_update(s); break;
    case 0x600: case 0x604: case 0x608: s->gpio_dir[(a - 0x600) / 4] = v; gpio_event(s, false); break;
    case 0x620: case 0x624: case 0x628: s->gpio_out[(a - 0x620) / 4] = v; gpio_event(s, false); break;
    case 0x630: case 0x634: case 0x638: i = (a - 0x630) / 4; s->gpio_out[i] |= v; gpio_event(s, false); break;
    case 0x640: case 0x644: case 0x648: i = (a - 0x640) / 4; s->gpio_out[i] &= ~v; gpio_event(s, false); break;
    case 0xb00:
        s->reg[a / 4] = v & ~(BIT(8) | BIT(16));
        if (v & BIT(8)) {
            spi_start(s, v);
        }
        break;
    case ESW + 0xc0: s->reg[a / 4] = v; mdio(s, v); break;
    case ETH + 0xa20: s->eth_int &= ~v; irq_update(s); break;
    case ETH + 0xa28: s->eth_mask = v; irq_update(s); break;
    case ETH + 0xa08:
        if (v & BIT(0)) { R(0x80c) = 0; }
        if (v & BIT(16)) { R(0x90c) = 0; }
        break;
    case WL + WL_INT: s->reg[a / 4] &= ~v; wl_irq(s); break;
    case WL + WL_MASK: s->reg[a / 4] = v; wl_irq(s); break;
    case WL + 0x8194: s->reg[a / 4] = v & ~BIT(31); break;  /* packet buffer command: done at once */
    case WL + 0x420c:
        for (i = 0; i < 16; i++) {
            if (v & BIT(i)) { WR(0x430c + i * 16) = 0; }
            if (v & BIT(16 + i)) { WR(0x440c + i * 16) = 0; }
        }
        break;
    case WL + 0x4208:
        s->reg[a / 4] = v & ~(BIT(1) | BIT(3));             /* DMA never busy */
        for (i = 0; i < 9; i++) { wl_tx(s, i); }
        break;
    case WL + 0x4308: case WL + 0x4318: case WL + 0x4328: case WL + 0x4338: case WL + 0x4348: case WL + 0x4358:
    case WL + 0x4368: case WL + 0x4378: case WL + 0x4388:
        s->reg[a / 4] = v; wl_tx(s, (a - WL - 0x4300) / 16); break;
    case ETH + 0x808: s->reg[a / 4] = v; eth_tx(s); break;
    case ETH + 0x908: case ETH + 0xa04:
        s->reg[a / 4] = v;
        eth_tx(s);
        if (s->nic) {
            qemu_flush_queued_packets(qemu_get_queue(s->nic));
        }
        break;
    default:
        s->reg[a / 4] = v;
        if (!(s->seen[a / 4] & 2) && !(a >= 0xb00 && a < 0xb40)) {
            s->seen[a / 4] |= 2;
            qemu_log_mask(LOG_UNIMP, "w610: write %08x = %08x pc %08x\n", (uint32_t)(0xb0000000 + a), v,
                          (uint32_t)s->cpu->env.active_tc.PC);
        }
    }
}
static const MemoryRegionOps io_ops = {
    .read = io_read, .write = io_write, .endianness = DEVICE_LITTLE_ENDIAN,
    .valid = { .min_access_size = 1, .max_access_size = 4 }, .impl = { .min_access_size = 1, .max_access_size = 4 },
};

/* ---- what U-Boot does: bootm fwA, then fwB */
static bool bootm(W610State *s, uint32_t off)
{
    uint8_t *f = memory_region_get_ram_ptr(&s->flash), h[64];
    uint32_t n, load, hcrc;
    memcpy(h, f + off, 64);
    n = ldl_be_p(h + 12); load = ldl_be_p(h + 16); hcrc = ldl_be_p(h + 4);
    memset(h + 4, 0, 4);
    if (ldl_be_p(h) != 0x27051956 || crc32(0, h, 64) != hcrc || n > FLASH_SIZE - off - 64 ||
        crc32(0, f + off + 64, n) != (uint32_t)ldl_be_p(h + 24)) {
        return false;
    }
    cpu_physical_memory_write(phys(load), f + off + 64, n);
    s->entry = ldl_be_p(h + 20);
    return true;
}
static void w610_reset(void *op)
{
    W610State *s = op;
    CPUMIPSState *env = &s->cpu->env;
    const char *what = "none";

    memset(s->reg, 0, REG_SIZE);
    s->reg[0x10 / 4] = 0x00144144;                          /* boot straps: 40 MHz crystal */
    bool link = s->nic && qemu_get_queue(s->nic)->peer;     /* no network attached = cable unplugged */
    s->reg[(ESW + 0x80) / 4] = link ? 0x3e000000 | 0x1f << 9 : 0;
    for (int i = 0; i < 32; i++) {
        s->phy[i][0] = 0x3100; s->phy[i][1] = link ? 0x786d : 0x7849;
        s->phy[i][4] = 0x05e1; s->phy[i][5] = 0x45e1;
    }
    s->irq_ena = s->eth_int = s->eth_mask = 0;
    memset(s->gpio_out, 0, sizeof(s->gpio_out)); memset(s->gpio_dir, 0, sizeof(s->gpio_dir));
    s->wel = false; s->vid = 1; s->chan = 1; s->fw_up = false;
    cpu_reset(CPU(s->cpu));
    irq_update(s); wl_irq(s);
    bool reload = s->reload || !(s->gpio_in[1] & BIT(PIN_RELOAD - 32));
    s->reload = false;  /* held at power-on: fwB */
    if (!reload && bootm(s, FWA)) {
        what = "fwA";
    } else if (bootm(s, FWB)) {
        what = "fwB";
    } else {
        CPU(s->cpu)->halted = 1;
    }
    env->active_tc.PC = (int32_t)s->entry;
    env->active_tc.gpr[29] = (int32_t)0x807ffff0;           /* U-Boot stack near the top of RAM */
    env->CP0_Status = 0;                                    /* U-Boot runs with BEV/ERL cleared, IRQs off */
    env->CP0_Config0 = (env->CP0_Config0 & ~7) | 3;
    compute_hflags(env);
    ev(s, "BOOT %s\n", what);
    gpio_event(s, true);
}

static NetClientInfo net_info = {
    .type = NET_CLIENT_DRIVER_NIC, .size = sizeof(NICState), .can_receive = eth_can_rx, .receive = eth_rx,
};
static void w610_realize(DeviceState *dev, Error **errp)
{
    W610State *s = W610(dev);
    s->reg = g_malloc0(REG_SIZE); s->seen = g_malloc0(REG_SIZE / 4);
    s->gpio_in[0] = BIT(13); s->gpio_in[1] = BIT(PIN_RELOAD - 32);
    memory_region_init_io(&s->io, OBJECT(dev), &io_ops, s, "w610.regs", REG_SIZE);
    memory_region_init_rom(&s->flash, OBJECT(dev), "w610.flash", FLASH_SIZE, &error_fatal);
    qdev_init_gpio_in(dev, irq_in, 32);
    qemu_macaddr_default_if_unset(&s->conf.macaddr);
    s->nic = qemu_new_nic(&net_info, &s->conf, TYPE_W610, dev->id, &dev->mem_reentrancy_guard, s);
}
static Property w610_props[] = {
    DEFINE_NIC_PROPERTIES(W610State, conf),
    DEFINE_PROP_BOOL("reload", W610State, reload, false),
    DEFINE_PROP_END_OF_LIST(),
};
static void w610_class_init(ObjectClass *k, void *data)
{
    DEVICE_CLASS(k)->realize = w610_realize;
    device_class_set_props(DEVICE_CLASS(k), w610_props);
}
static const TypeInfo w610_type = {
    .name = TYPE_W610, .parent = TYPE_SYS_BUS_DEVICE, .instance_size = sizeof(W610State), .class_init = w610_class_init,
};
static void w610_register(void) { type_register_static(&w610_type); }
type_init(w610_register)

static void w610_init(MachineState *m)
{
    static const struct { hwaddr a; int irq; } uart[] = { { 0xc00, 20 }, { 0xd00, 21 }, { 0xe00, 22 } };
    MemoryRegion *mem = get_system_memory();
    Clock *clk = clock_new(OBJECT(m), "cpu-refclk");
    DeviceState *dev = qdev_new(TYPE_W610);
    W610State *s = W610(dev);

    clock_set_hz(clk, 580000000);                           /* CP0 Count runs at half of this, 290 MHz */
    s->cpu = mips_cpu_create_with_clock(m->cpu_type, clk, false);
    cpu_mips_irq_init_cpu(s->cpu);
    cpu_mips_clock_init(s->cpu);

    qemu_configure_nic_device(dev, true, NULL);
    sysbus_realize_and_unref(SYS_BUS_DEVICE(dev), &error_fatal);
    memory_region_add_subregion(mem, 0, m->ram);
    memory_region_add_subregion(mem, REG_PHYS, &s->io);
    memory_region_add_subregion(mem, FLASH_PHYS, &s->flash);
    for (int i = 0; i < 3; i++) {
        serial_mm_init(mem, REG_PHYS + uart[i].a, 2, qdev_get_gpio_in(dev, uart[i].irq), 2500000, serial_hd(i),
                       DEVICE_LITTLE_ENDIAN);
    }
    if (serial_hd(3)) {
        qemu_chr_fe_init(&s->ev, serial_hd(3), &error_fatal);
        qemu_chr_fe_set_handlers(&s->ev, ev_can_read, ev_read, NULL, NULL, s, NULL, true);
    }
    if (serial_hd(4)) {
        qemu_chr_fe_init(&s->air, serial_hd(4), &error_fatal);
        qemu_chr_fe_set_handlers(&s->air, air_can_read, air_read, NULL, NULL, s, NULL, true);
    }
    if (!m->firmware ||
        load_image_size(m->firmware, memory_region_get_ram_ptr(&s->flash), FLASH_SIZE) != FLASH_SIZE) {
        error_report("w610: give a 2 MB flash image with -bios");
        exit(1);
    }
    s->fd = open(m->firmware, O_WRONLY);
    if (s->fd < 0) {
        error_report("w610: the flash file must be writable");
        exit(1);
    }
    qemu_register_reset(w610_reset, s);
}
static void w610_machine(MachineClass *mc)
{
    mc->desc = "USR-W610 (MT7628KN, eCos)";
    mc->init = w610_init;
    mc->default_cpu_type = MIPS_CPU_TYPE_NAME("24KEc");
    mc->default_ram_id = "w610.ram";
    mc->default_ram_size = 8 * MiB;
}
DEFINE_MACHINE("w610", w610_machine)
