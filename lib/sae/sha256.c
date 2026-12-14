#include "sha256.h"
static const uint32_t K[64] = {
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2};
#define R(x,n) (((x) >> (n)) | ((x) << (32 - (n))))

static void block(uint32_t h[8], const uint8_t *p)
{
    uint32_t w[64], v[8];
    int i;
    for (i = 0; i < 16; i++, p += 4)
        w[i] = (uint32_t)p[0] << 24 | p[1] << 16 | p[2] << 8 | p[3];
    for (; i < 64; i++)
        w[i] = w[i-16] + w[i-7] + (R(w[i-15],7) ^ R(w[i-15],18) ^ (w[i-15] >> 3))
             + (R(w[i-2],17) ^ R(w[i-2],19) ^ (w[i-2] >> 10));
    for (i = 0; i < 8; i++) v[i] = h[i];
    for (i = 0; i < 64; i++) {
        uint32_t a = v[0], e = v[4];
        uint32_t t1 = v[7] + (R(e,6) ^ R(e,11) ^ R(e,25)) + ((e & v[5]) ^ (~e & v[6])) + K[i] + w[i];
        uint32_t t2 = (R(a,2) ^ R(a,13) ^ R(a,22)) + ((a & v[1]) ^ (a & v[2]) ^ (v[1] & v[2]));
        int j;
        for (j = 7; j > 0; j--) v[j] = v[j-1];
        v[4] += t1;
        v[0] = t1 + t2;
    }
    for (i = 0; i < 8; i++) h[i] += v[i];
}

static void add(struct sha256 *s, const uint8_t *p, unsigned n)
{
    while (n--) {
        s->buf[s->len++ & 63] = *p++;
        if (!(s->len & 63)) block(s->h, s->buf);
    }
}

static void init(struct sha256 *s)
{
    static const uint32_t H[8] = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
                                  0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
    int i;
    for (i = 0; i < 8; i++) s->h[i] = H[i];
    s->len = 0;
}

static void done(struct sha256 *s, uint8_t out[32])
{
    uint32_t bits = s->len * 8;
    uint8_t c = 0x80, len[8] = {0, 0, 0, 0, bits >> 24, bits >> 16, bits >> 8, bits};
    int i;
    add(s, &c, 1);
    for (c = 0; (s->len & 63) != 56; ) add(s, &c, 1);
    add(s, len, 8);
    for (i = 0; i < 32; i++) out[i] = s->h[i/4] >> (24 - 8 * (i & 3));
}

/* HMAC-SHA256 over several pieces; key up to 64 bytes */
void w_hmac_sha256(const uint8_t *key, unsigned klen, int n, const uint8_t *const *p,
                 const unsigned *len, uint8_t out[32])
{
    struct sha256 s;
    uint8_t pad[64], in[32];
    int i, round;
    for (round = 0; round < 2; round++) {
        for (i = 0; i < 64; i++) pad[i] = ((unsigned)i < klen ? key[i] : 0) ^ (round ? 0x5c : 0x36);
        init(&s);
        add(&s, pad, 64);
        if (!round) for (i = 0; i < n; i++) add(&s, p[i], len[i]);
        else add(&s, in, 32);
        done(&s, round ? out : in);
    }
}
