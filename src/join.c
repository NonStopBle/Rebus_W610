/* SAE authentication for client interface 0. Runs from flash, called from the hooks in hooks.S
 * on the stock MLME thread. Progress goes to a ring in RAM that the poll thread reports:
 * 5ae1 commit sent, 5ae2 router commit ok and confirm sent, 600d router confirm ok,
 * e001 password length, e002 commit failed, e003 bad router commit, e004 bad router confirm,
 * e005 no memory, e006 fell back to stock after 3 attempts (retried after 5 s), e007 unexpected
 * RSN IE, e1xx router status xx, 4a01 pairwise key derived (4-way message 1 handled),
 * 5a9e SA Query answered, 5a0d unprotected deauth held and SA Query sent, 5a0c the router
 * answered it, 5a0f no answer so the deauth is obeyed. */
#include "join.h"
#include "sae.h"
#include "sha256.h"

#ifndef HOST
#define RAM       ((volatile struct ram *)RAM_ADDR)
#define FW(ret, addr, ...) ((ret (*)(__VA_ARGS__))(addr))
#define fw_alloc  FW(int,  0x801294b8, void *, u8 **, u32)
#define fw_free   FW(void, 0x80128f3c, void *, u8 *)
#define fw_header FW(void, 0x8009b00c, void *, u8 *, int, int, const u8 *, const u8 *, int)
#define fw_send   FW(void, 0x800bd3d0, void *, int, u8 *, u32)
#define fw_cancel FW(void, 0x800bf208, void *, u8 *)
#define fw_arm    FW(void, 0x800bf598, void *, u32)
#define fw_enq    FW(void, 0x800b355c, void *, int, int, u32, void *, u32)
#define stock_req FW(void, 0x800a3acc, void *, u8 *)
#define stock_rsp FW(void, 0x800a2bec, void *, u8 *)
#define fw_aes    FW(int,  0x800b0b38, const u8 *, u32, const u8 *, u32, u8 *, u32 *)
#define BATX_SLOT (*(volatile u32 *)0x8001a46c)
#define fw_uptime FW(u32,  0x801acbf0, u32 *)
static u32 cycles(void) { u32 v; __asm__ volatile("mfc0 %0,$9" : "=r"(v)); return v; }
#define STACK 8192
void call_on(void *pAd, u8 *elem, void (*fn)(void *, u8 *), void *top);
#define CALL(p, e, fn, c) call_on(p, e, fn, (c)->stack + STACK)
#define MGMT_TX_ENTRY 0x9c11882cu
void *memset(void *, int, unsigned);
#endif

/* ms to wait for each SAE reply: slow access points need more than the stock 300 */
#define SAE_WAIT 2000

/* client interface 0 fields in the driver's main structure */
#define PW(p)      ((p) + 0x68910)
#define PWLEN(p)   (*((p) + 0x68974))
#define BSSID(p)   ((p) + 0x1543a)
#define ALG(p)     (*(u16 *)((p) + 0x15462))
#define STATE(p)   (*(u32 *)((p) + 0x688e8))
#define TIMER(p)   ((p) + 0x687d8)
#define HALF(e)    (*(u16 *)((e) + 1636))     /* 0 = client interface 0 */
#define LEN(e)     (*(u32 *)((e) + 1608))
#define RSNE(p)    ((p) + 0x68b01)            /* RSN IE body put in assoc request and message 2 */
#define RSNELEN(p) (*((p) + 0x68c00))

struct ctx {
    struct wsae s;
    u32 attempts, count, last;
    u8 *pAd;
    u8 own[6];
    u8 tk[16];                      /* pairwise key, and our protected management frame counter */
    u32 pn;
    u32 keyed, asked;               /* uptime of the pairwise key and of an unanswered SA Query */
    u16 id;                         /* id of that query */
#ifndef HOST
    u8 stack[STACK] __attribute__((aligned(8)));
#endif
};

static void say(u16 code) { u32 w = RAM->wr; RAM->log[w & 7] = code; RAM->wr = w + 1; }
static void copy(u8 *d, const u8 *s, unsigned n) { while (n--) *d++ = *s++; }
static int same(const u8 *a, const u8 *b, unsigned n) { while (n--) if (*a++ != *b++) return 0; return 1; }

static struct ctx *get_ctx(void *pAd)
{
    u8 *m = 0;
    if (!RAM->ctx) {
        if (fw_alloc(pAd, &m, sizeof(struct ctx) + 8) || !m) return 0;
        m += -(u32)(unsigned long)m & 7;
        memset(m, 0, sizeof(struct ctx));
        RAM->ctx = (u32)(unsigned long)m;
    }
    return (struct ctx *)(unsigned long)RAM->ctx;
}

/* HMAC(password, counters): unpredictable only to someone without the password.
 * No hardware random source is known on this chip; good enough for a test, not a product. */
static int rng(u8 *out, unsigned n)
{
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    u32 seed[3] = { cycles(), fw_uptime(0), ++c->count };
    u8 h[32];
    const u8 *p[2] = { (const u8 *)seed, c->own };
    unsigned len[2] = { sizeof seed, 6 };
    if (n > 32) return -1;
    w_hmac_sha256(PW(c->pAd), PWLEN(c->pAd), 2, p, len, h);
    copy(out, h, n);
    return 0;
}

/* one AKM, at the usual offsets: WPA2-PSK (2) or SAE (8) */
static int rsne_ok(u8 *pAd)
{
    u8 *r = RSNE(pAd);
    return RSNELEN(pAd) >= 20 && r[0] == 1 && r[6] == 1 && r[12] == 1 && r[14] == 0 && r[15] == 0x0f
        && r[16] == 0xac && (r[17] == 2 || r[17] == 8);
}

/* SAE needs AKM 8 and "management frame protection capable"; stock login gets AKM 2 back */
static void rsne_set(u8 *pAd, int sae)
{
    u8 *r = RSNE(pAd);
    r[17] = sae ? 8 : 2;
    r[18] = sae ? r[18] | 0x80 : r[18] & 0x7f;
}

static int send_auth(u8 *pAd, u16 seq, const u8 *body, unsigned n)
{
    u8 *b = 0;
    if (fw_alloc(pAd, &b, 1600) || !b) return -1;
    fw_header(pAd, b, 11, 0, BSSID(pAd), BSSID(pAd), 0);
    b[24] = 3; b[25] = 0; b[26] = seq; b[27] = 0; b[28] = 0; b[29] = 0;
    copy(b + 30, body, n);
    fw_send(pAd, 0, b, 30 + n);
    fw_free(pAd, b);
    return 0;
}

/* the client's own address, taken from a header the driver builds */
static int own_addr(u8 *pAd, u8 *out)
{
    u8 *b = 0;
    if (fw_alloc(pAd, &b, 64) || !b) return -1;
    fw_header(pAd, b, 11, 0, BSSID(pAd), BSSID(pAd), 0);
    copy(out, b + 10, 6);
    fw_free(pAd, b);
    return 0;
}

static void do_request(void *vp, u8 *elem)
{
    u8 *pAd = vp, flag[8], commit[WSAE_COMMIT_LEN];
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    (void)elem;
    fw_cancel(TIMER(pAd), flag);
    c->pAd = pAd;
    c->attempts++;
    c->keyed = 0;
    c->last = fw_uptime(0);
    if (own_addr(pAd, c->own) || wsae_commit(&c->s, c->own, BSSID(pAd), PW(pAd), PWLEN(pAd), rng, commit)
        || send_auth(pAd, 1, commit, sizeof commit)) {
        say(0xe002);
        STATE(pAd) = 1;                 /* let the stock timeout report the failure */
        fw_arm(TIMER(pAd), 300);
        return;
    }
    ALG(pAd) = 3;
    STATE(pAd) = 1;
    fw_arm(TIMER(pAd), SAE_WAIT);
    say(0x5ae1);
}

static void do_response(void *vp, u8 *elem)
{
    u8 *pAd = vp, *f = elem, flag[8], confirm[WSAE_CONFIRM_LEN], msg[10];
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    u32 len = LEN(elem);
    u16 seq, status;
    if (STATE(pAd) != 1 || len < 30 || len > 1600 || !same(f + 10, BSSID(pAd), 6)) return;
    seq = f[26] | f[27] << 8;
    status = f[28] | f[29] << 8;
    if (status) { say(0xe100 | (status & 0xff)); return; }   /* the timer ends this attempt */
    if (seq == 1) {
        if (wsae_process_commit(&c->s, f + 30, len - 30) || wsae_confirm(&c->s, confirm)
            || send_auth(pAd, 2, confirm, sizeof confirm)) { say(0xe003); return; }
        fw_cancel(TIMER(pAd), flag);
        fw_arm(TIMER(pAd), SAE_WAIT);
        say(0x5ae2);
    } else if (seq == 2) {
        if (wsae_check_confirm(&c->s, f + 30, len - 30)) { say(0xe004); return; }
        fw_cancel(TIMER(pAd), flag);
        STATE(pAd) = 0;
        memset(msg, 0, sizeof msg);     /* status 0, interface 0 */
        msg[9] = 0xff;                  /* as the stock handler: not a repeater */
        fw_enq(pAd, 22, 2, sizeof msg, msg, HALF(elem));
        c->attempts = 0;
        say(0x600d);
        /* the request for association is built after the message queued above is handled */
        if (rsne_ok(pAd)) { rsne_set(pAd, 1); RAM->sae = 1; }
        else say(0xe007);
    }
}

/* Login the stock way. After an SAE attempt the request still names algorithm 3, which the stock
 * sender refuses without reporting a result; ask for open authentication instead. */
static void stock_login(void *vp, u8 *elem)
{
    u8 *pAd = vp;
    if (*(u16 *)(elem + 6) == 3) { *(u16 *)(elem + 6) = 0; ALG(pAd) = 0; }
    stock_req(vp, elem);
}

__attribute__((used)) void sae_send(void *vp, u8 *elem)
{
    u8 *pAd = vp;
    struct ctx *c;
    say(0x0b00 | (HALF(elem) & 0xff));
    if (HALF(elem) != 0) { stock_req(vp, elem); return; }
    if (RAM->sae) {                     /* every new login starts from the stock state */
        RAM->sae = 0;
        if (rsne_ok(pAd)) rsne_set(pAd, 0);
    }
    if (PWLEN(pAd) < 8 || PWLEN(pAd) > 63) { say(0xe001); stock_login(vp, elem); return; }
    if (!(c = get_ctx(pAd))) { say(0xe005); stock_login(vp, elem); return; }
    if (c->attempts >= 3 && fw_uptime(0) - c->last > 5) c->attempts = 0;
    if (c->attempts >= 3) { say(0xe006); stock_login(vp, elem); return; }
    CALL(pAd, elem, do_request, c);
}

static void aes(const u8 *key, const u8 *in, u8 *out) { u32 n = 16; fw_aes(in, 16, key, 16, out, &n); }

/* CCMP for a management frame: h is the 24-byte header with Protected set, out gets the 8-byte
 * CCMP header, the encrypted body and the 8-byte MIC (CCM, M = 8, L = 2). */
static void ccmp_mgmt(const u8 *tk, u32 pn, const u8 *h, const u8 *body, unsigned n, u8 *out)
{
    u8 x[16], a[16], s[16], aad[32];
    unsigned i, k;
    out[0] = pn; out[1] = pn >> 8; out[2] = 0; out[3] = 0x20;
    out[4] = pn >> 16; out[5] = pn >> 24; out[6] = 0; out[7] = 0;
    memset(a, 0, sizeof a);
    a[0] = 0x59; a[1] = 0x10;                   /* flags; nonce: management, A2, packet number */
    copy(a + 2, h + 10, 6);
    a[10] = pn >> 24; a[11] = pn >> 16; a[12] = pn >> 8; a[13] = pn;
    a[14] = n >> 8; a[15] = n;
    aes(tk, a, x);
    memset(aad, 0, sizeof aad);
    aad[1] = 22;
    aad[2] = h[0]; aad[3] = (h[1] & 0xc7) | 0x40;   /* retry, power, more data masked */
    copy(aad + 4, h + 4, 18);
    aad[22] = h[22] & 0x0f;                         /* sequence number masked */
    for (k = 0; k < 32; k += 16) { for (i = 0; i < 16; i++) x[i] ^= aad[k + i]; aes(tk, x, x); }
    for (k = 0; k < n; k += 16) { for (i = 0; i < 16 && k + i < n; i++) x[i] ^= body[k + i]; aes(tk, x, x); }
    a[0] = 0x01; a[14] = 0; a[15] = 0;
    for (k = 0; k < n; k += 16) {
        a[15] = k / 16 + 1;
        aes(tk, a, s);
        for (i = 0; i < 16 && k + i < n; i++) out[8 + k + i] = body[k + i] ^ s[i];
    }
    a[15] = 0;
    aes(tk, a, s);
    for (i = 0; i < 8; i++) out[8 + n + i] = x[i] ^ s[i];
}

/* Sends the Block Ack response. A PMF router drops it unless it is encrypted. Anything that is not
 * a unicast Block Ack action to our router during a WPA3 session goes to the stock sender as it is. */
__attribute__((used)) void sae_mgmt_tx(void *vp, int queue, u8 *f, u32 len)
{
    u8 *pAd = vp, *b = 0;
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    if (!RAM->sae || !c || len < 25 || len > 256 || f[0] != 0xd0 || (f[1] & 0x40) || f[24] != 3
        || !same(f + 4, BSSID(pAd), 6) || fw_alloc(pAd, &b, 1600) || !b) {
        fw_send(pAd, queue, f, len);
        return;
    }
    copy(b, f, 24);
    b[1] |= 0x40;
    ccmp_mgmt(c->tk, ++c->pn, b, f + 24, len - 24, b + 24);
    fw_send(pAd, queue, b, len + 16);
    fw_free(pAd, b);
}

/* Replaces the stock PTK derivation at 4-way message 1 while RAM->sae is set (same arguments).
 * SAE uses KDF-SHA256 with the SAE PMK; CCMP needs 48 bytes of it. The stock PMK is not used. */
__attribute__((used)) void sae_ptk(void *pAd, const u8 *stock_pmk, const u8 *anonce, const u8 *aa,
                                   const u8 *snonce, const u8 *sa, u8 *out, unsigned len)
{
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    static const char label[] = "Pairwise key expansion";
    u8 data[76], h[32], i[2] = { 1, 0 }, bits[2] = { 0x80, 0x01 };   /* 384 */
    const u8 *p[4] = { i, (const u8 *)label, data, bits };
    unsigned n[4] = { 2, sizeof label - 1, sizeof data, 2 }, k, x;
    int low;
    (void)pAd; (void)stock_pmk;
    for (k = 0; k < 6 && aa[k] == sa[k]; k++);
    low = k < 6 && aa[k] < sa[k];
    copy(data, low ? aa : sa, 6); copy(data + 6, low ? sa : aa, 6);
    for (k = 0; k < 32 && anonce[k] == snonce[k]; k++);
    low = k < 32 && anonce[k] < snonce[k];
    copy(data + 12, low ? anonce : snonce, 32); copy(data + 44, low ? snonce : anonce, 32);
    memset(out, 0, len);
    for (x = 0; x < 48 && x < len; x += 32, i[0]++) {
        w_hmac_sha256(c->s.pmk, 32, 4, p, n, h);
        copy(out + x, h, (len < 48 ? len : 48) - x < 32 ? (len < 48 ? len : 48) - x : 32);
    }
    /* bytes 32..47 are the CCMP key; the counter restarts only with a new key */
    if (len >= 48 && !same(c->tk, out + 32, 16)) { copy(c->tk, out + 32, 16); c->pn = 0; }
    c->keyed = fw_uptime(0);
    c->asked = 0;
    BATX_SLOT = (u32)(unsigned long)MGMT_TX_ENTRY;
    say(0x4a01);
}

/* SA Query (action category 8): 0 = request, 1 = response, then a 2-byte id. Always protected. */
static void sa_query_send(struct ctx *c, u8 kind, u8 id0, u8 id1)
{
    u8 *pAd = c->pAd, *b = 0, body[4] = { 8, kind, id0, id1 };
    if (fw_alloc(pAd, &b, 1600) || !b) return;
    fw_header(pAd, b, 13, 0, BSSID(pAd), BSSID(pAd), 0);
    b[1] |= 0x40;
    ccmp_mgmt(c->tk, ++c->pn, b, body, 4, b + 24);
    fw_send(pAd, 0, b, 24 + 4 + 16);
    fw_free(pAd, b);
}

/* Every action frame passes here (classifier hook). The router asks "are you still there?" and
 * drops a client that does not respond; its response to our own question clears it. The hardware
 * has already decrypted protected frames; unprotected ones and other senders are ignored. */
__attribute__((used)) void action_rx(const u8 *f)
{
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    if (!RAM->sae || !c || f[0] != 0xd0 || !(f[1] & 0x40) || f[24] != 8 || !same(f + 10, BSSID(c->pAd), 6))
        return;
    if (f[25] == 0) {
        sa_query_send(c, 1, f[26], f[27]);
        say(0x5a9e);
    } else if (f[25] == 1 && c->asked && f[26] == (u8)c->id && f[27] == c->id >> 8) {
        c->asked = 0;
        say(0x5a0c);
    }
}

/* Deauth and disassoc pass here; returns 1 to drop the frame. An unprotected one from our router
 * may be forged, or may come from a router that restarted and no longer has our keys. So ask it
 * with a protected SA Query: the real session answers. If another one arrives 2 s later with the
 * question still open, obey it. Group-addressed frames are left to the stock code, which ignores
 * them. */
__attribute__((used)) int leave_rx(const u8 *f)
{
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    u32 now;
    if (!RAM->sae || !c || !c->keyed || (f[1] & 0x40) || !same(f + 4, c->own, 6)
        || !same(f + 10, BSSID(c->pAd), 6)) return 0;
    now = fw_uptime(0);
    if (now - c->keyed < 2) return 0;       /* 4-way handshake may still be running */
    if (c->asked && now - c->asked <= 30) {
        if (now - c->asked < 2) return 1;
        c->asked = 0;
        say(0x5a0f);
        return 0;
    }
    c->id++;
    c->asked = now;
    sa_query_send(c, 0, c->id, c->id >> 8);
    say(0x5a0d);
    return 1;
}

/* the hook calls this only for algorithm 3 */
__attribute__((used)) void sae_rx(void *vp, u8 *elem)
{
    struct ctx *c = (struct ctx *)(unsigned long)RAM->ctx;
    if (HALF(elem) != 0 || !c) { stock_rsp(vp, elem); return; }
    CALL(vp, elem, do_response, c);
}

/* Called for each row of the site survey. e is the driver's scan entry: beacon IE length at 232,
 * IEs from 234. If the RSN IE offers SAE (AKM 8), replaces the security column text. */
void sae_scan(const unsigned char *e, char *out)
{
    const unsigned char *p = e + 234;
    int left = e[232] | e[233] << 8;
    if (left > 1024) return;
    for (; left >= 2 && left >= p[1] + 2; left -= p[1] + 2, p += p[1] + 2) {
        if (p[0] != 48) continue;
        int len = p[1], at = 8, n, sae = 0, psk = 0;   /* version, group suite, pairwise count */
        const unsigned char *b = p + 2;
        if (len < at) return;
        at += 4 * (b[6] | b[7] << 8);
        if (len < at + 2) return;
        n = b[at] | b[at + 1] << 8;
        for (at += 2; n > 0 && at + 4 <= len; n--, at += 4) {
            if (b[at] != 0 || b[at + 1] != 0x0f || b[at + 2] != 0xac) continue;
            if (b[at + 3] == 8) sae = 1;
            if (b[at + 3] == 2 || b[at + 3] == 6) psk = 1;
        }
        if (sae) {
            const char *s = psk ? "WPA3MIX/AES" : "WPA3SAE/AES";
            while ((*out++ = *s++)) ;
        }
        return;
    }
}
