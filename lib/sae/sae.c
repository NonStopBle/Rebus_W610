/* SAE client, IEEE 802.11 12.4, group 19, hunting-and-pecking.
 * Loop count is fixed at 40 but the arithmetic inside is not constant time. */
#include "sae.h"
#include "sha256.h"
#include "uECC.h"
#include "uECC_vli.h"
#define N 8     /* words in a P-256 number */

static void copy(void *d, const void *s, unsigned n) { uint8_t *a = d; const uint8_t *b = s; while (n--) *a++ = *b++; }
static int differ(const uint8_t *a, const uint8_t *b, unsigned n) { unsigned r = 0; while (n--) r |= *a++ ^ *b++; return r; }
static int below(const uint32_t *a, const uint32_t *b) { return uECC_vli_cmp(a, b, N) < 0; }
static int above1(const uint32_t *a) { return uECC_vli_numBits(a, N) > 1; }

/* KDF-Hash-Length: HMAC(key, le16(i) || label || context || le16(bits)) */
static void kdf(const uint8_t key[32], const char *label, const uint8_t *ctx, unsigned ctxlen,
                uint8_t *out, unsigned outlen)
{
    uint8_t i[2] = {0, 0}, bits[2] = {(outlen * 8) & 255, (outlen * 8) >> 8};
    const uint8_t *p[4] = {i, (const uint8_t *)label, ctx, bits};
    unsigned len[4] = {2, 0, ctxlen, 2};
    while (label[len[1]]) len[1]++;
    for (; outlen; outlen -= 32, out += 32) {
        i[0]++;
        w_hmac_sha256(key, 32, 4, p, len, out);   /* outlen is always 32 or 64 */
    }
}

/* y = sqrt(x^3 - 3x + b) mod p; returns 1 if x is on the curve */
static int curve_y(uint32_t y[N], const uint32_t x[N], uECC_Curve c)
{
    const uint32_t *p = uECC_curve_p(c);
    uint32_t rhs[N], t[N];
    uECC_vli_modSquare_fast(rhs, x, c);
    uECC_vli_modMult_fast(rhs, rhs, x, c);
    uECC_vli_modSub(rhs, rhs, x, p, N);
    uECC_vli_modSub(rhs, rhs, x, p, N);
    uECC_vli_modSub(rhs, rhs, x, p, N);
    uECC_vli_modAdd(rhs, rhs, uECC_curve_b(c), p, N);
    uECC_vli_set(y, rhs, N);
    uECC_vli_mod_sqrt(y, c);
    uECC_vli_modSquare_fast(t, y, c);
    return uECC_vli_equal(t, rhs, N);
}

/* password element by hunting and pecking */
static int derive_pwe(uint32_t pwe[2*N], const uint8_t *a, const uint8_t *b,
                      const uint8_t *pw, unsigned pwlen, uECC_Curve c)
{
    const uint32_t *p = uECC_curve_p(c);
    uint8_t key[12], seed[32], val[32], prime[32], ctr;
    const uint8_t *in[2] = {pw, &ctr};
    unsigned len[2] = {pwlen, 1};
    uint32_t x[N], y[N];
    int found = 0, i;
    for (i = 0; i < 6 && a[i] == b[i]; i++) ;
    if (i < 6 && a[i] < b[i]) { const uint8_t *t = a; a = b; b = t; }
    copy(key, a, 6);
    copy(key + 6, b, 6);
    uECC_vli_nativeToBytes(prime, 32, p);
    for (ctr = 1; ctr <= 40; ctr++) {
        w_hmac_sha256(key, 12, 2, in, len, seed);
        kdf(seed, "SAE Hunting and Pecking", prime, 32, val, 32);
        uECC_vli_bytesToNative(x, val, 32);
        if (below(x, p) && curve_y(y, x, c) && !found) {
            if ((y[0] & 1) != (seed[31] & 1)) uECC_vli_sub(y, p, y, N);
            uECC_vli_set(pwe, x, N);
            uECC_vli_set(pwe + N, y, N);
            found = 1;
        }
    }
    return !found;
}

static int random_scalar(uint32_t k[N], wsae_rng_t rng, uECC_Curve c)
{
    uint8_t b[32];
    int i;
    for (i = 0; i < 64; i++) {
        if (rng(b, 32)) return -1;
        uECC_vli_bytesToNative(k, b, 32);
        if (above1(k) && below(k, uECC_curve_n(c))) return 0;
    }
    return -1;
}

static void put_point(uint8_t out[64], const uint32_t pt[2*N])
{
    uECC_vli_nativeToBytes(out, 32, pt);
    uECC_vli_nativeToBytes(out + 32, 32, pt + N);
}

int wsae_commit(struct wsae *s, const uint8_t own_mac[6], const uint8_t peer_mac[6],
               const uint8_t *pw, unsigned pwlen, wsae_rng_t rng, uint8_t out[WSAE_COMMIT_LEN])
{
    uECC_Curve c = uECC_secp256r1();
    const uint32_t *n = uECC_curve_n(c);
    uint32_t mask[N], elem[2*N];
    int tries;
    s->have_keys = 0;
    s->sc = 0;
    if (derive_pwe(s->pwe, own_mac, peer_mac, pw, pwlen, c)) return -1;
    for (tries = 0; ; tries++) {
        if (tries == 8 || random_scalar(s->rnd, rng, c) || random_scalar(mask, rng, c)) return -1;
        uECC_vli_modAdd(s->own_scalar, s->rnd, mask, n, N);
        if (above1(s->own_scalar)) break;
    }
    uECC_point_mult(elem, s->pwe, mask, c);
    uECC_vli_sub(elem + N, uECC_curve_p(c), elem + N, N);    /* element = -(mask * PWE) */
    uECC_vli_nativeToBytes(s->own, 32, s->own_scalar);
    put_point(s->own + 32, elem);
    out[0] = 19;
    out[1] = 0;
    copy(out + 2, s->own, 96);
    return 0;
}

int wsae_process_commit(struct wsae *s, const uint8_t *in, unsigned len)
{
    static const uint8_t zero[32];
    uECC_Curve c = uECC_secp256r1();
    const uint32_t *p = uECC_curve_p(c), *n = uECC_curve_n(c);
    uint32_t scalar[N], elem[2*N], k[2*N], q[2*N], sum[N];
    uint8_t kb[32], seed[32], ctx[32], keys[64];
    const uint8_t *kp = kb;
    unsigned klen = 32;
    /* extra elements after the fixed fields are ignored; anti-clogging tokens are not handled */
    if (len < WSAE_COMMIT_LEN || in[0] != 19 || in[1]) return -1;
    in += 2;
    uECC_vli_bytesToNative(scalar, in, 32);
    uECC_vli_bytesToNative(elem, in + 32, 32);
    uECC_vli_bytesToNative(elem + N, in + 64, 32);
    if (!above1(scalar) || !below(scalar, n) || !below(elem, p) || !below(elem + N, p)
        || !uECC_valid_point(elem, c))
        return -1;
    if (!differ(in, s->own, 96)) return -1;                  /* reflected commit */
    uECC_point_mult(k, s->pwe, scalar, c);
    uECC_point_add(k, k, elem, c);
    if (uECC_vli_isZero(k, N) && uECC_vli_isZero(k + N, N)) return -1;
    uECC_point_mult(q, k, s->rnd, c);
    uECC_vli_set(k, q, 2*N);
    if (uECC_vli_isZero(k, N) && uECC_vli_isZero(k + N, N)) return -1;
    copy(s->peer, in, 96);
    uECC_vli_nativeToBytes(kb, 32, k);
    w_hmac_sha256(zero, 32, 1, &kp, &klen, seed);              /* keyseed = H(0, k) */
    uECC_vli_modAdd(sum, s->own_scalar, scalar, n, N);
    uECC_vli_nativeToBytes(ctx, 32, sum);
    kdf(seed, "SAE KCK and PMK", ctx, 32, keys, 64);
    copy(s->kck, keys, 32);
    copy(s->pmk, keys + 32, 32);
    copy(s->pmkid, ctx, 16);
    s->have_keys = 1;
    return 0;
}

static void confirm(const struct wsae *s, const uint8_t sc[2], const uint8_t *first,
                    const uint8_t *second, uint8_t out[32])
{
    const uint8_t *p[3] = {sc, first, second};
    unsigned len[3] = {2, 96, 96};
    w_hmac_sha256(s->kck, 32, 3, p, len, out);
}

int wsae_confirm(struct wsae *s, uint8_t out[WSAE_CONFIRM_LEN])
{
    if (!s->have_keys) return -1;
    s->sc++;
    out[0] = s->sc & 255;
    out[1] = s->sc >> 8;
    confirm(s, out, s->own, s->peer, out + 2);
    return 0;
}

int wsae_check_confirm(struct wsae *s, const uint8_t *in, unsigned len)
{
    uint8_t want[32];
    if (!s->have_keys || len < WSAE_CONFIRM_LEN) return -1;
    confirm(s, in, s->peer, s->own, want);
    return differ(want, in + 2, 32) ? -1 : 0;
}
