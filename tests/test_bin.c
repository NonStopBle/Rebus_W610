/* Binary jobs (the Rebus packJobsBinary format) loaded by the engine, on the PC.
 * tests/data/building_j_e.jobs.bin is made by the Rebus packer (depends/pack_cfg_binary.py pack_jobs) from the user's building_j_e config:
 * 2 source devices (14 and 6 registers) and 6 links ("Copy Registers From" by device id). */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "jobs.h"
static u8 blk[200000], blob[8192];
int main(int argc, char **argv)
{
    FILE *f = fopen(argc > 1 ? argv[1] : "../tests/data/building_j_e.jobs.bin", "rb");
    assert(f); int n = fread(blob, 1, sizeof blob, f); fclose(f);
    struct mtab *t = (struct mtab *)blk; tab_init(t, JOBS_MAX, DEFS_MAX, VALS_MAX);
    int j = job_load_bin(t, blob, n);
    /* 14 + 6 own jobs; the links: 2 x 14 (uid 15, 16 of device 2001) and 4 x 6 (uid 18, 17, 21, 20 of device 2002) */
    assert(j == 14 + 6 + 2 * 14 + 4 * 6 && t->nj == j && !t->full);
    assert(t->nd == 20);                                   /* a follower shares the definition of its source */
    assert(t->job[0].slave == 13 && job_def(t, 0)->addr == 3203 && job_def(t, 0)->count == 4 && job_def(t, 0)->dtype == 7 && job_def(t, 0)->rid == 1001);
    assert(job_def(t, 0)->interval == 1 && job_def(t, 0)->func == 3);          /* 10 ms = 1 tick */
    assert(job_def(t, 13)->rid == 1025 && job_def(t, 13)->addr == 3223);
    assert(t->job[14].slave == 14 && job_def(t, 14)->rid != 0);                 /* second device: its own register ids */
    for (int i = 20; i < 48; i++) assert(t->job[i].src && t->job[i].slave == (i < 34 ? 15 : 16) && job_def(t, i) == job_def(t, t->job[i].src - 1));
    for (int i = 48; i < j; i++) assert(t->job[i].src > 14 && t->job[i].src <= 20);
    int u[4] = {18, 17, 21, 20};
    for (int k = 0; k < 4; k++) for (int r = 0; r < 6; r++) assert(t->job[48 + k * 6 + r].slave == u[k] && t->job[48 + k * 6 + r].src == 15 + r);
    /* the packet carries the register ids of the Rebus config: a follower sends the id of its source's register under its own unit id */
    static u8 pk[pack_max(JOBS_MAX)];
    int pn = job_pack(t, 0, 0, pk, -1);
    assert(pk[0] == '#' && pk[2] == 'f' && pn > 5);
    assert(pk[5] == 7 && pk[6] == 13 && pk[7] + (pk[8] << 8) == 1001);          /* type 7, unit 13, register id 1001 */
    printf("test_bin ok: %d jobs, %d definitions, %d value bytes, blob %d bytes\n", t->nj, t->nd, t->nv, n);
    /* damaged blobs: cut anywhere never crashes and never loads more than the whole */
    for (int cut = 0; cut < n; cut++) {
        tab_reset(t); int c = job_load_bin(t, blob, cut); assert(c >= 0 && c <= j);
    }
    /* the image in flash: header + the Rebus blob + extra entries (a write job, a live read job) */
    {
        static u8 im[JIMG_MAX + 16];
        u8 *p = im; memset(im, 0xff, sizeof im);
        memcpy(p, "JBIN", 4); p[8] = 100; p[9] = 0; p[10] = JF_DEBUG; p[11] = 2; p[12] = n; p[13] = n >> 8; p[6] = 7; p[7] = 0;
        memcpy(p + JIMG_HDR, blob, n);
        u8 *e = p + JIMG_HDR + n;
        u8 w[JIMG_EXT] = {9, 6, 5, 0, 1, 0, 5, 0, 0, 0, 0xd2, 0x04, 0, 0};            /* slave 9, function 6, register 5, one register, value 1234, every 0 = once */
        u8 l[JIMG_EXT] = {10, 3, 0, 1, 2, 0, 6, 1, 0xe8, 0x03, 0, 0, 0, 0};           /* slave 10, function 3, register 256, 2 registers, live, every 1000 ms */
        memcpy(e, w, JIMG_EXT); memcpy(e + JIMG_EXT, l, JIMG_EXT);
        int total = JIMG_HDR + n + 2 * JIMG_EXT;
        u16 c = mb_crc(p + 6, total - 6); p[4] = c; p[5] = c >> 8;
        assert(jimg_len(im, JIMG_MAX) == total && jimg_len(im, total) == total && !jimg_len(im, total - 1));
        tab_reset(t); int k = job_load_img(t, im);
        assert(k == j + 2 && !t->full);
        assert(t->job[j].slave == 9 && job_def(t, j)->func == 6 && job_def(t, j)->addr == 5 && job_def(t, j)->interval == 0 && !t->job[j].live);
        assert(job_val(t, j)[0] == 0xd2 && job_val(t, j)[1] == 0x04);
        assert(t->job[j + 1].slave == 10 && t->job[j + 1].live && job_def(t, j + 1)->addr == 256 && job_def(t, j + 1)->count == 2 && job_def(t, j + 1)->interval == 100);
        /* any changed byte of the image is refused (the crc), as is an erased or half written sector */
        for (int i = 0; i < total; i++) { im[i] ^= 1; assert(!jimg_len(im, JIMG_MAX)); im[i] ^= 1; }
        u8 er[JIMG_MAX]; memset(er, 0xff, sizeof er); assert(!jimg_len(er, JIMG_MAX));
        for (int cut = 0; cut < total; cut++) assert(!jimg_len(im, cut));
        printf("image ok: %d bytes, %d jobs\n", total, k);
    }
    /* an image made by the page (tools/test/jimg.js: reads of slaves 13 and 14, three followers of slaves 20 and 21, one write job) */
    {
        static u8 pi[JIMG_MAX]; FILE *g = fopen("../tests/data/page.jimg", "rb"); assert(g); int pl = fread(pi, 1, sizeof pi, g); fclose(g);
        assert(jimg_len(pi, pl) == pl && pi[8] == 0xe8 && pi[9] == 3 && pi[10] == (JF_SINGLE | JF_BLOCK));
        tab_reset(t); int k = job_load_img(t, pi);
        assert(k == 7 && !t->full && t->nd == 5);
        assert(t->job[0].slave == 13 && job_def(t, 0)->addr == 3203 && job_def(t, 0)->rid == 1 && job_def(t, 1)->addr == 3059 && job_def(t, 1)->rid == 2);
        assert(t->job[2].slave == 14 && job_def(t, 2)->func == 4 && job_def(t, 2)->interval == 200 && job_def(t, 2)->rid == 3);
        assert(t->job[3].slave == 20 && t->job[3].src == 1 && job_def(t, 3) == job_def(t, 0) && t->job[5].slave == 21 && job_def(t, 5)->interval == 50);
        assert(t->job[6].slave == 9 && job_def(t, 6)->func == 6 && job_val(t, 6)[0] == 0xd2 && job_val(t, 6)[1] == 4);
        printf("page image ok: %d jobs\n", k);
    }
    /* empty, and a link to an id that does not exist */
    u8 e[2] = {0, 0}; tab_reset(t); assert(job_load_bin(t, e, 2) == 0);
    return 0;
}
