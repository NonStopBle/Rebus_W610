/* join.c on the PC: firmware calls stubbed, hostap's own sae.c acting as the router. */
#include "utils/includes.h"
#include "utils/common.h"
#include "common/sae.h"
#include <assert.h>
#include <sys/mman.h>
#include <sys/random.h>

int sha256_prf_bits(const u8 *, size_t, const char *, const u8 *, size_t, u8 *, size_t);
int hmac_sha256_vector(const u8 *, size_t, size_t, const u8 *[], const size_t *, u8 *);
int hkdf_extract(size_t hl, const u8 *salt, size_t sl, size_t n, const u8 *addr[], const size_t *len, u8 *prk)
{ assert(hl == 32); return hmac_sha256_vector(salt, sl, n, addr, len, prk); }
const char *wpa_key_mgmt_txt(int a, int b) { return ""; }
u32 wpa_akm_to_suite(int a) { return 0; }
int hkdf_expand(size_t h, const u8 *p, size_t pl, const char *l, u8 *o, size_t ol) { assert(0); return -1; }
const struct dh_group *dh_groups_get(int id) { return NULL; }
int random_get_bytes(void *b, size_t n) { return getrandom(b, n, 0) != (ssize_t)n; }

#include "join.h"
static struct ram ram;
#define RAM (&ram)
static u8 pad[0x70000], tx[1700]; static unsigned txlen; static int armed, enq, stock_reqs, stock_rsps, ticks;
static int fw_alloc(void *p, u8 **b, u32 n) { *b = mmap(0, n, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0); return *b == MAP_FAILED; }
static void fw_free(void *p, u8 *b) {}
static void fw_header(void *p, u8 *h, int sub, int tods, const u8 *da, const u8 *bssid, int i) { assert(sub == 11 || sub == 13); memset(h, 0, 24); h[0] = sub << 4; memcpy(h + 4, da, 6); memcpy(h + 16, bssid, 6); memcpy(h + 10, "\2\0\0\0\0\2", 6); }
static void fw_send(void *p, int q, u8 *b, u32 n) { memcpy(tx, b, n); txlen = n; }
static void fw_cancel(void *t, u8 *f) { armed = 0; }
static void fw_arm(void *t, u32 ms) { assert(t == pad + 0x687d8 && (ms == 300 || ms == 2000)); armed = 1; }
static void fw_enq(void *p, int m, int t, u32 len, void *msg, u32 half) { static const u8 z[10] = {0,0,0,0,0,0,0,0,0,0xff}; assert(m == 22 && t == 2 && len == 10 && half == 0 && !memcmp(msg, z, 10)); enq++; }
/* the stock sender refuses any algorithm but open (0) and shared key (1) */
static void stock_req(void *p, u8 *e) { assert(*(u16 *)(e + 1636) || *(u16 *)(e + 6) < 2); stock_reqs++; }
static void stock_rsp(void *p, u8 *e) { stock_rsps++; }
static u32 now = 200; static u32 fw_uptime(u32 *p) { return now; }
static u32 cycles(void) { return ticks += 12345; }
#define CALL(p, e, fn, c) fn(p, e)
#include <openssl/aes.h>
static u32 slot;
#define BATX_SLOT slot
#define MGMT_TX_ENTRY 0x9c11882cu
static int fw_aes(const u8 *in, u32 n, const u8 *key, u32 kl, u8 *out, u32 *ol)
{ AES_KEY k; assert(n == 16 && kl == 16 && *ol >= 16); AES_set_encrypt_key(key, 128, &k); AES_encrypt(in, out, &k); return 0; }
u8 *ccmp_encrypt(const u8 *tk, u8 *frame, size_t len, size_t hdrlen, const u8 *qos, const u8 *a1,
                 const u8 *a2, const u8 *a3, const u8 *pn, int keyid, size_t *out_len);
#include "join.c"

static const u8 sta[6] = {2,0,0,0,0,2}, bss[6] = {2,0,0,0,0,1};
static u8 elem[1700];
static void rx(int seq, int status, const u8 *body, unsigned n)
{
    memset(elem, 0, sizeof elem); memcpy(elem + 4, sta, 6); memcpy(elem + 10, bss, 6);
    elem[0] = 0xb0; elem[24] = 3; elem[26] = seq; elem[28] = status; memcpy(elem + 30, body, n);
    *(u32 *)(elem + 1608) = 30 + n; *(u16 *)(elem + 1636) = 0;
    sae_rx(pad, elem);
}
static u16 code(void) { return ram.log[(ram.wr - 1) & 7]; }
static void request(void) { u8 e[1700] = {0}; *(u16 *)(e + 6) = 3; *(u16 *)(e + 1636) = 0; txlen = 0; sae_send(pad, e); }

int main(void)
{
    const char *pw = "join test password";
    int groups[] = {19, 0};
    memcpy(pad + 0x68910, pw, strlen(pw)); pad[0x68974] = strlen(pw);
    memcpy(pad + 0x1543a, bss, 6);
    static const u8 rsne[20] = {1,0, 0,0x0f,0xac,4, 1,0, 0,0x0f,0xac,4, 1,0, 0,0x0f,0xac,2, 0,0};
    memcpy(pad + 0x68b01, rsne, 20); pad[0x68c00] = 20;
    wpa_debug_level = MSG_ERROR;
    for (int round = 0; round < 50; round++) {
        struct sae_data ap; const u8 *tok = NULL; size_t tl = 0; struct wpabuf *a = wpabuf_alloc(512), *b = wpabuf_alloc(512);
        memset(&ap, 0, sizeof ap);
        request();
        assert(txlen == 128 && tx[24] == 3 && tx[26] == 1 && !memcmp(tx + 4, bss, 6) && !memcmp(tx + 10, sta, 6));
        assert(*(u32 *)(pad + 0x688e8) == 1 && armed && code() == 0x5ae1);
        assert(!sae_set_group(&ap, 19));
        assert(!sae_prepare_commit(bss, sta, (const u8 *)pw, strlen(pw), &ap));
        assert(sae_parse_commit(&ap, tx + 30, txlen - 30, &tok, &tl, groups, 0, NULL) == 0); ap.state = SAE_COMMITTED;
        assert(!sae_write_commit(&ap, a, NULL, NULL, 0)); assert(!sae_process_commit(&ap));
        rx(1, 0, wpabuf_head(a), wpabuf_len(a));
        assert(txlen == 64 && tx[26] == 2 && armed && code() == 0x5ae2);
        assert(!sae_check_confirm(&ap, tx + 30, txlen - 30, NULL));
        assert(!sae_write_confirm(&ap, b));
        rx(2, 0, wpabuf_head(b), wpabuf_len(b));
        assert(code() == 0x600d && enq == round + 1 && !armed && *(u32 *)(pad + 0x688e8) == 0);
        assert(ram.sae == 1 && pad[0x68b01 + 17] == 8 && pad[0x68b01 + 18] == 0x80);
        {   /* pairwise key against hostap's KDF, with addresses and nonces in both orders */
            u8 an[32], sn[32], data[76], got[64], want[48];
            random_get_bytes(an, 32); random_get_bytes(sn, 32);
            const u8 *aa = round & 1 ? sta : bss, *sa = round & 1 ? bss : sta;
            sae_ptk(pad, NULL, an, aa, sn, sa, got, 64);
            int m = memcmp(an, sn, 32) < 0;
            memcpy(data, bss, 6); memcpy(data + 6, sta, 6);
            memcpy(data + 12, m ? an : sn, 32); memcpy(data + 44, m ? sn : an, 32);
            assert(!sha256_prf_bits(ap.pmk, 32, "Pairwise key expansion", data, 76, want, 384));
            assert(!memcmp(got, want, 48) && !got[48] && !got[63] && code() == 0x4a01);
            assert(slot == MGMT_TX_ENTRY);
        }
        {   /* protected Block Ack response against hostap's CCMP */
            u8 tk[16], f[300] = {0xd0, 0}, ref_in[300];
            struct ctx *c = (struct ctx *)(unsigned long)ram.ctx;
            memcpy(tk, c->tk, 16);
            for (unsigned len = 25; len <= 80; len++) {
                random_get_bytes(f + 2, len - 2); f[0] = 0xd0; f[1] = round & 1 ? 0x08 : 0;
                memcpy(f + 4, bss, 6); memcpy(f + 10, sta, 6); memcpy(f + 16, bss, 6); f[24] = 3;
                sae_mgmt_tx(pad, 0, f, len);
                u32 n = c->pn; u8 pn[6] = {0, 0, n >> 24, n >> 16, n >> 8, n};
                size_t rl; memcpy(ref_in, f, len);
                u8 *ref = ccmp_encrypt(tk, ref_in, len, 24, NULL, NULL, NULL, NULL, pn, 0, &rl);
                assert(ref && rl == len + 16 && txlen == rl);
                ref[1] |= 0x40;
                assert(!memcmp(tx, ref, rl));
                free(ref);
            }
            {   /* SA Query: protected response with the request's id, nothing for anything else */
                u8 q[34] = {0xd0, 0x40}, want[28] = {0xd0, 0}; size_t rl;
                memcpy(q + 10, bss, 6); q[24] = 8; q[26] = 0x12; q[27] = round;
                txlen = 0; action_rx(q);
                memcpy(want + 4, bss, 6); memcpy(want + 10, sta, 6); memcpy(want + 16, bss, 6);
                want[24] = 8; want[25] = 1; want[26] = 0x12; want[27] = round;
                u32 n = c->pn; u8 pn[6] = {0, 0, n >> 24, n >> 16, n >> 8, n};
                u8 *ref = ccmp_encrypt(tk, want, 28, 24, NULL, NULL, NULL, NULL, pn, 0, &rl);
                assert(ref && rl == 44 && txlen == 44);
                ref[1] |= 0x40;
                assert(!memcmp(tx, ref, rl) && code() == 0x5a9e);
                free(ref);
                txlen = 0; q[1] = 0; action_rx(q); q[1] = 0x40;
                q[25] = 1; action_rx(q); q[25] = 0;
                q[10] ^= 2; action_rx(q);
                assert(!txlen);
            }
            {   /* unprotected deauth/disassoc: asked back with SA Query before it is believed */
                u8 d[26] = {0xc0, 0}, want[28] = {0xd0, 0}, r[34] = {0xd0, 0x40}; size_t rl;
                memcpy(d + 4, sta, 6); memcpy(d + 10, bss, 6); d[24] = 7;
                txlen = 0; assert(!leave_rx(d) && !txlen);                /* keys just derived */
                now += 3;
                assert(leave_rx(d) == 1 && txlen == 44 && code() == 0x5a0d);
                memcpy(want + 4, bss, 6); memcpy(want + 10, sta, 6); memcpy(want + 16, bss, 6);
                want[24] = 8; want[26] = c->id; want[27] = c->id >> 8;
                u32 n = c->pn; u8 pn[6] = {0, 0, n >> 24, n >> 16, n >> 8, n};
                u8 *ref = ccmp_encrypt(tk, want, 28, 24, NULL, NULL, NULL, NULL, pn, 0, &rl);
                assert(ref && rl == 44); ref[1] |= 0x40; assert(!memcmp(tx, ref, rl)); free(ref);
                txlen = 0; assert(leave_rx(d) == 1 && !txlen);            /* still waiting */
                memcpy(r + 10, bss, 6); r[24] = 8; r[25] = 1; r[26] = c->id ^ 1; r[27] = c->id >> 8;
                action_rx(r); assert(c->asked);                           /* wrong id */
                r[26] = c->id; action_rx(r); assert(!c->asked && code() == 0x5a0c);
                now += 3;
                assert(leave_rx(d) == 1 && txlen == 44);                  /* answered: asks again */
                now += 2;
                assert(!leave_rx(d) && code() == 0x5a0f);                 /* no answer: believed */
                assert(leave_rx(d) == 1); now += 31;
                assert(leave_rx(d) == 1);                                 /* old question expired */
                txlen = 0; d[1] = 0x40; assert(!leave_rx(d)); d[1] = 0;
                d[10] ^= 2; assert(!leave_rx(d)); d[10] ^= 2;
                memset(d + 4, 0xff, 6); assert(!leave_rx(d)); memcpy(d + 4, sta, 6);
                ram.sae = 0; assert(!leave_rx(d) && !txlen); ram.sae = 1;
            }
            f[24] = 4; sae_mgmt_tx(pad, 0, f, 40); assert(txlen == 40 && !memcmp(tx, f, 40));   /* public action */
            f[24] = 3; f[4] ^= 2; sae_mgmt_tx(pad, 0, f, 40); assert(txlen == 40 && !memcmp(tx, f, 40));
            f[4] ^= 2; ram.sae = 0; sae_mgmt_tx(pad, 0, f, 40); assert(txlen == 40 && !memcmp(tx, f, 40)); ram.sae = 1;
        }
        wpabuf_free(a); wpabuf_free(b);
    }
    /* refusals, then fallback to stock after three attempts */
    for (int i = 0; i < 3; i++) { request(); rx(1, 77, (const u8 *)"", 0); assert(code() == 0xe177 - 0xe177 + 0xe100 + 77); }
    assert(stock_reqs == 0 && !ram.sae && pad[0x68b01 + 17] == 2 && pad[0x68b01 + 18] == 0);
    request(); assert(stock_reqs == 1 && code() == 0xe006 && !txlen);
    now += 6;  request(); assert(stock_reqs == 1 && txlen == 128);   /* tries again after 5 s */
    /* bad input is rejected without a success */
    ((struct ctx *)(unsigned long)ram.ctx)->attempts = 0;
    request(); u8 junk[96] = {19}; rx(1, 0, junk, sizeof junk); assert(code() == 0xe003);
    rx(2, 0, junk, 34); assert(code() == 0xe004 && enq == 50);
    pad[0x68974] = 0; request(); assert(stock_reqs == 2 && code() == 0xe001);
    {   /* site survey renaming */
        static const u8 akm[3][3] = {{1, 8, 0}, {2, 2, 8}, {1, 2, 0}};
        static const char *want[3] = {"WPA3SAE/AES", "WPA3MIX/AES", "WPA2PSK/AES"};
        for (int i = 0; i < 3; i++) {
            u8 e[1324] = {0}, *p = e + 234;
            int n = akm[i][0], len = 14 + 4 * n + 2;
            memcpy(p, "\x00\x02hi", 4); p += 4;            /* SSID IE first */
            p[0] = 48; p[1] = len; p[2] = 1; p[8] = 1; memcpy(p + 10, "\x00\x0f\xac\x04", 4); p[14] = n;
            for (int k = 0; k < n; k++) { memcpy(p + 16 + 4 * k, "\x00\x0f\xac", 3); p[19 + 4 * k] = akm[i][1 + k]; }
            e[232] = 4 + 2 + len;
            char out[32] = "WPA2PSK/AES";
            sae_scan(e, out); assert(!strcmp(out, want[i]));
            for (int cut = 0; cut < e[232]; cut++) {          /* truncated IEs leave the text alone */
                u8 t[1324]; memcpy(t, e, sizeof t); t[232] = cut; strcpy(out, "x");
                sae_scan(t, out); assert(!strcmp(out, "x"));
            }
        }
    }
    puts("join test OK");
}
