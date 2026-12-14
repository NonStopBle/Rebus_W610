/* Our client against hostap's own sae.c acting as the access point. */
#include "utils/includes.h"
#include "utils/common.h"
#include "common/sae.h"
#include <assert.h>
#include <sys/random.h>
#include "sae.h"

/* from hostap wpa_common.c, which drags in far more; SHA-256 only, the other two are log/H2E helpers */
int hmac_sha256_vector(const u8 *, size_t, size_t, const u8 *[], const size_t *, u8 *);
int hkdf_extract(size_t hl, const u8 *salt, size_t sl, size_t n, const u8 *addr[], const size_t *len, u8 *prk)
{ assert(hl == 32); return hmac_sha256_vector(salt, sl, n, addr, len, prk); }
const char *wpa_key_mgmt_txt(int a, int b) { return ""; }
u32 wpa_akm_to_suite(int a) { return 0; }

/* H2E/FFC paths, unused here */
int hkdf_expand(size_t h, const u8 *p, size_t pl, const char *l, u8 *o, size_t ol) { assert(0); return -1; }
const struct dh_group *dh_groups_get(int id) { return NULL; }
int random_get_bytes(void *b, size_t n) { return getrandom(b, n, 0) != (ssize_t)n; }

static int rng(uint8_t *p, unsigned n) { return getrandom(p, n, 0) != (ssize_t)n; }

static int run(const u8 *apmac, const u8 *stamac, const char *stapw, const char *appw)
{
    struct wsae us;
    struct sae_data ap;
    u8 c[WSAE_COMMIT_LEN], f[WSAE_CONFIRM_LEN];
    const u8 *tok = NULL; size_t toklen = 0;
    int groups[] = {19, 0};
    struct wpabuf *b = wpabuf_alloc(512), *d = wpabuf_alloc(512);
    memset(&ap, 0, sizeof(ap));
    assert(!wsae_commit(&us, stamac, apmac, (const u8 *)stapw, strlen(stapw), rng, c));
    assert(!sae_set_group(&ap, 19));
    assert(!sae_prepare_commit(apmac, stamac, (const u8 *)appw, strlen(appw), &ap));
    assert(sae_parse_commit(&ap, c, sizeof(c), &tok, &toklen, groups, 0, NULL) == 0);
    ap.state = SAE_COMMITTED;
    assert(!sae_write_commit(&ap, b, NULL, NULL, 0));
    assert(!sae_process_commit(&ap));
    assert(!wsae_process_commit(&us, wpabuf_head(b), wpabuf_len(b)));
    assert(!wsae_confirm(&us, f));
    int ap_ok = !sae_check_confirm(&ap, f, sizeof(f), NULL);
    assert(!sae_write_confirm(&ap, d));
    int us_ok = !wsae_check_confirm(&us, wpabuf_head(d), wpabuf_len(d));
    assert(ap_ok == us_ok);
    if (ap_ok) assert(!memcmp(us.pmk, ap.pmk, 32) && !memcmp(us.pmkid, ap.pmkid, 16));
    wpabuf_free(b); wpabuf_free(d); sae_clear_data(&ap);
    return ap_ok;
}

int main(void)
{
    int i;
    wpa_debug_level = MSG_ERROR;
    for (i = 0; i < 500; i++) {
        u8 a[6], s[6], r[8];
        char pw[64];
        rng(a, 6); rng(s, 6); rng(r, 8);
        snprintf(pw, sizeof(pw), "%.*s%02x%02x%02x%02x", i % 40, "a long passphrase padding padding padding", r[0], r[1], r[2], r[3]);
        assert(run(a, s, pw, pw));
    }
    for (i = 0; i < 20; i++) {
        u8 a[6] = {2,0,0,0,0,1}, s[6] = {2,0,0,0,0,2};
        assert(!run(a, s, "right password", "wrong password"));
    }
    puts("PASS: 500 handshakes match hostap (PMK and PMKID), 20 wrong passwords rejected");
    return 0;
}
