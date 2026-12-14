/* libc pieces the compiler may call, plus a root that keeps the whole API when measuring size */
#include "sae.h"
void *memcpy(void *d, const void *s, unsigned n) { char *a = d; const char *b = s; while (n--) *a++ = *b++; return d; }
void *memset(void *d, int c, unsigned n) { char *a = d; while (n--) *a++ = c; return d; }
void *api[] __attribute__((section(".keep"))) = {wsae_commit, wsae_process_commit, wsae_confirm, wsae_check_confirm};
void entry(void) { }
