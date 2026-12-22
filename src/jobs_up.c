#include "fw.h"
#include "jobs.h"
#ifndef HOST
#define fw_alloc  FN(u8 *, 0x801a32e4, u32)
#define fw_free   FN(void, 0x801a3500, void *)
/* do_cmd command JOBS_BIN: the page posts the job image (jobs.h) as the multipart field "jobs"; it is checked, written to its own flash sector and read back.
 * The command table of the stock web server (0x8021816c, name pointer + handler, found by the dispatcher 0x80015a2c) gets this handler in place of LOAD_CERT (tools/build/ui_slot.py).
 * The field is found the way the stock firmware upload does it (0x80005614: request, field name, &length). The flash functions are the ones the stock U-Boot setting backup uses
 * (0x80012f08..0x80012f78): erase(offset, length), write(offset, buffer, length); rule 5 of firmware_skill.md: no flash code of ours runs during the write, so the SAE hooks are switched
 * off meanwhile (the first word of struct ram). Returns 0 (done), or -6 (no field, wrong image, write not confirmed): the same refusal as the stock upload. */
#define req_field FN(const u8 *, 0x80005614, void *, const char *, int *)
/* NOT the checked wrappers 0x80071088 / 0x80071608: they only accept erase 0x20000..0x2ffff and write below 0x30000 or at 0x40000 (assert, return -1, found by disassembly 2026-12-21), so
 * 0x1ff000 was silently refused. The unchecked functions below have the same arguments (offset, [buffer,] length). */
#define fl_erase  FN(int, 0x8007032c, u32, u32)
#define fl_write  FN(int, 0x800713d8, u32, const u8 *, u32)
#define JIMG_OFF  0x1ff000
#define RAM_ENABLED (*(volatile u32 *)0x8001a470)
__attribute__((used))
int jobs_upload(void *ctx)
{
    int n = 0, r = -6;
    const u8 *f = req_field(ctx, "jobs", &n);
    if (!f || !jimg_len(f, n)) return -6;
    n = jimg_len(f, n);
    u8 *b = fw_alloc(JIMG_MAX);
    if (!b) return -6;
    for (int i = 0; i < JIMG_MAX; i++) b[i] = i < n ? f[i] : 0xff;
    u32 en = RAM_ENABLED;
    RAM_ENABLED = 0;
    fl_erase(JIMG_OFF, 0x1000); fl_write(JIMG_OFF, b, (n + 3) & ~3u);      /* the stock code ignores their results too: the read back tells */
    r = 0;
    for (int i = 0; i < n; i++) if (((const volatile u8 *)0xBC1FF000)[i] != b[i]) r = -6;
    RAM_ENABLED = en;
    fw_free(b);
    return r;
}
/* Page handler of /EN/jobs.html: the saved job image, byte for byte, so the page can show the jobs again and check an upload. Table entry as for vals.html (flags 9, page pointer = the sector,
 * tools/build/ui_slot.py). No valid image: 4 bytes "NONE" (the page treats anything that is not an image as "no jobs"). */
#define send_page FN(void, 0x8000beac, void *, const u8 *, u32, u32)
void jobs_page(void *ctx, const u8 *unused)
{
    const u8 *im = (const u8 *)0xBC1FF000; int n = jimg_len(im, JIMG_MAX);
    if (n) send_page(ctx, im, 0, n); else send_page(ctx, (const u8 *)"NONE", 0, 4);
}
#endif
