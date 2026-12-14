#include <stdint.h>
struct sha256 { uint32_t h[8], len; uint8_t buf[64]; };
void w_hmac_sha256(const uint8_t *key, unsigned klen, int n, const uint8_t *const *p,
                 const unsigned *len, uint8_t out[32]);
