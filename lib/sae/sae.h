/* Minimal SAE (WPA3-Personal) client: group 19 (P-256), hunting-and-pecking. No libc. */
#include <stdint.h>
#define WSAE_COMMIT_LEN  98   /* group(2) scalar(32) element(64) */
#define WSAE_CONFIRM_LEN 34   /* send-confirm(2) confirm(32) */

/* must fill n bytes with random data; return 0 on success */
typedef int (*wsae_rng_t)(uint8_t *p, unsigned n);

struct wsae {
    uint32_t pwe[16], rnd[8], own_scalar[8];
    uint8_t own[96], peer[96];              /* scalar || element, big endian */
    uint8_t kck[32], pmk[32], pmkid[16];
    uint16_t sc;
    int have_keys;
};

/* All return 0 on success. */
int wsae_commit(struct wsae *s, const uint8_t own_mac[6], const uint8_t peer_mac[6],
               const uint8_t *pw, unsigned pwlen, wsae_rng_t rng, uint8_t out[WSAE_COMMIT_LEN]);
int wsae_process_commit(struct wsae *s, const uint8_t *in, unsigned len);
int wsae_confirm(struct wsae *s, uint8_t out[WSAE_CONFIRM_LEN]);
int wsae_check_confirm(struct wsae *s, const uint8_t *in, unsigned len);
