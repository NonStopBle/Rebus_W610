# Web UI — Stock Server Reverse Engineering

> **Status 2026-12-15:** section 7 below is read from the firmware (dumps/backup_good.bin) and is the truth. Where sections 1, 2, 4 and 5 disagree with it, section 7 wins: the slot labels in the table above were guessed from slot order, and Basic Auth / `admin:admin` is unconfirmed.
> `src/webui/index.html` (3,976 bytes compressed) was tested in Chrome against `tools/test/fake_w610.py` (load, add job, Save stores `200 1,3,0,2,5;2,3,10,2,5`, no console errors). Not on the board yet.

## 1. How pages are stored

### Firmware image structure
The full firmware (`new_join.bin`) is a single LZMA-compressed stream
(outer compression: preset 9, dict 8 MB, lc=3 lp=0 pb=2) stored in the
`webui` partition at flash offset **0x50000**.  Inside the decompressed
stream are the RTOS code, data, and the **web page slots** — each slot
is an independent LZMA sub-stream.

### Per-slot LZMA format
Each compressed slot occupies bytes `[offset .. offset+size)` in the
decompressed firmware image:

| Bytes     | Meaning                              |
|-----------|--------------------------------------|
| `0`       | LZMA property byte (`lc/lp/pb`)      |
| `1..4`    | Unpacked dictionary size (little-endian uint32) |
| `5..12`   | Unpacked size (little-endian uint64) |
| `13..`    | LZMA compressed data stream          |

A slot ends where the next `\x5d\x00\x00` marker is found (the marker
that starts the next LZMA property byte).  The `(offset, size)` table
in `build/pages.txt` is written by the decompression loop in
`patch_join.py`.

### The slots (from `build/pages.txt`)

`build/pages.txt` lists **41 slots** (offsets are decimal values within
the decompressed image):

| Slot | Offset(hex)   | Size   | Content |
|------|---------------|--------|---------|
| 1    | 0x212ec8 | 4889  | utils.js (shared) |
| 2    | 0x1f2c68 | 1927  | Chinese page |
| 3    | 0x1f33ef | 4295  | Chinese page |
| 4    | 0x1f44b6 | 4469  | Quick page (fast.html) / WPA3 patched |
| 5    | 0x1f562b | 6418  | Chinese page |
| 6    | 0x1f7327 | 1853  | Chinese page |
| 7    | 0x1f7a64 | 7604  | sta_config.html (44 KB uncompressed) |
| 8    | 0x1f9818 | 3852  | Station page / site_survey |
| 9    | 0x1faa2d | 2339  | index.html (login) / Chinese page |
| 10   | 0x1fb350 | 587   | do_cmd.html |
| 11   | 0x1fb59b | 3806  | mb.html (Modbus Polling) / Chinese page |
| 12   | 0x1fc479 | 1866  | fast.html / Chinese page |
| 13   | 0x1fcbc3 | 572   | Chinese page |
| 14   | 0x1fcf03 | 914   | Chinese page |
| 15   | 0x1fd295 | 914   | Chinese page |
| 16   | 0x1fd627 | 907   | Chinese page |
| 17   | 0x1fd9b2 | 743   | Chinese page |
| 18   | 0x1fde10 | 5102  | Chinese page |
| 19   | 0x1ff1fe | 1315  | Chinese page |
| 20   | 0x1ff721 | 2345  | Chinese page |
| 21   | 0x2002a1 | 2014  | 404 error page / fallback |
| 22   | 0x2013ad | 4372  | (unknown) |
| 23   | 0x204279 | 1851  | (unknown) |
| 24   | 0x206725 | 3836  | (unknown) |
| 25   | 0x20792a | 2057  | (unknown) |
| 26   | 0x208133 | 595   | (unknown) |
| 27   | 0x208386 | 3826  | (unknown) |
| 28   | 0x209278 | 1682  | (unknown) |
| 29   | 0x20990a | 570   | (unknown) |
| 30   | 0x209c48 | 914   | (unknown) |
| 31   | 0x209fda | 914   | (unknown) |
| 32   | 0x20a36c | 907   | (unknown) |
| 33   | 0x20a6f7 | 742   | (unknown) |
| 34   | 0x20be98 | 1310  | (unknown) |
| 35   | 0x20c3b6 | 2203  | (unknown) |
| 36   | 0x20ceb1 | 1937  | (unknown) |
| 37   | 0x20dac6 | 711   | (unknown) |
| 38   | 0x2141e1 | 2468  | Application page (main UI) |
| 39   | 0x214b85 | 1928  | (unknown) |
| 40   | 0x21530d | 1190  | (unknown) |
| 41   | 0x2157b3 | 1220  | (unknown) |

Total compressed bytes across all slots: **93,964 bytes**.

### How the HTTP server finds pages

The HTTP handler maintains a **name-to-slot-index table** (linear scan
over null-terminated strings in `.rodata` at ~`0x1b7f20`).  The table
maps base names (`"sta_config.html"`, `"index.html"`, `"do_cmd.html"`,
etc.) to a slot number (0-based).  The slot number indexes a parallel
`(offset, size)` array to find the compressed data.

When a GET request arrives:

1. Parse URL path -> strip `/EN/` prefix -> extract base name.
2. Linear scan the string table -> slot index.
3. Read `(offset, size)` from the parallel array.
4. Decompress `image[offset .. offset+size]` with LZMA (same properties
   stored in the 5-byte header of the slot).
5. Serve the decompressed HTML.

### `do_cmd.html` — settings POST API

There is **no JSON API**.  Settings are manipulated via POST to
`do_cmd.html` using form-encoded data.

#### Pattern

```
POST /do_cmd.html
Content-Type: application/x-www-form-urlencoded

CMD=<cmd_name>&GO=<page_name>&SET0=<dec_id>=<value>
```

#### Examples (from `tools/device/set_sta.py`)

```
CMD=LAN GO=sta_config.html SET0=5130=MySSID
```

The `SET0`, `SET1`, ... keys carry a **decimal setting ID** and value.
The `cmd_name` (`LAN`, `WLAN`, `STATUS`, `WAN`, ...) tells the server
which subsystem to update.  The `GO` parameter tells the server which
page to return after the update.

### How settings values are embedded in pages

Each page's HTML contains `addCfg('name', 0xHEX_ID, 'value')` calls
embedded in `<script>` blocks.  The server replaces the `'value'`
portion at **hardcoded insertion offsets** before serving the page.

Example from extracted pages:

```javascript
var ssid = "";
addCfg('SSID', 0x1401, ssid);
```

When the server reads a page, it scans for `addCfg()` lines,
looks up the setting store (NVRAM), and replaces the third argument
with the current value.  This means insertion offsets must not shift
when pages are patched.

### Reading settings from a page (getCfg pattern)

A GET request for a page returns the HTML with the server-rendered
`addCfg()` calls.  To extract a setting value, parse the HTML for:

```
addCfg('NAME', 0xHEXID, 'value')
```

### JavaScript helpers on pages

Stock pages use these JS helpers:

| Function       | Purpose                                          |
|----------------|--------------------------------------------------|
| `getCfg(name)` | Reads `addCfg()` lines from the page source and returns the last `'value'` for `name` |
| `form2Cfg()`   | Serialises form fields to `SET0=id=val&SET1=id=val...` pairs |
| `subForm(action, params, callback)` | Posts to `action` (e.g. `do_cmd.html`) with the params |
| `init()`       | Page initialisation hook called on load            |

## 2. Login

The stock web server uses **HTTP Basic Authentication**.

### Credentials

- **Username:** `admin`
- **Password:** `admin` (or blank on initial firmware)

### Flow

1. Client requests any page -> server responds `401 Unauthorized` with
   `WWW-Authenticate: Basic realm="Login"`.
2. Client resubmits with `Authorization: Basic YWRtaW46YWRtaW4=`
   (base64 of `admin:admin`).
3. Server validates; on success serves the requested page.

The login check is implemented as a simple username/password comparison
against hardcoded values in the HTTP handler code — **no session,
no token, no cookie**.  Every request is authenticated independently.

### Login page

The `index.html` page (slot 9, 587 bytes compressed) serves as the
landing page with the stock login form.  **Per the project's decision
the stock login is retained**; the USR UI will be served as a
separate page (e.g. `usr.html`).

## 3. Page editing — insertion offsets

Each page has **hardcoded byte offsets** within the decompressed content
where the server injects variable values (language code, settings, MAC
address, etc.).  These offsets must be preserved when patching — any
shift breaks the insertion logic.

### Known insertion offsets

| Page              | Offset  | Content                    |
|-------------------|---------|----------------------------|
| Application page  | 378     | `addCfg()` block           |
| Application page  | 23281   | `var slanV=""` (language)  |
| Station page      | ~450    | Settings insertion         |
| Station page      | ~30000  | MAC address insertion      |
| Quick page        | 450     | Settings insertion         |
| Quick page        | ~30000  | MAC address insertion      |

### How patch_join.py preserves offsets

1. Decompress the slot to a bytearray.
2. Patch the desired bytes **in-place** (same length).
3. Recompress with the **same LZMA properties** (dictionary size,
   lc/lp/pb) that were used originally.

This ensures the insertion offsets remain valid because the compressed
stream occupies the same bytes at the same positions (the 5-byte header
is preserved, and the data bytes are a different compression of
content with the same length as before).

## 4. Slot-merging strategy for USR (step 2)

### Requirement

The USR UI (`index.html` + `script.js` + shim) needs approximately
21-22 KB of **uncompressed** space.  Compressed, it should be roughly
3.5-5.5 KB (based on the stock compression ratio of ~17% for HTML).

### Available contiguous blocks

The 41 slots form **16 contiguous blocks** (in the decompressed image,
adjacent slots with no gap between them):

```
Block  Slots   Compressed size   Notes
-----  ------  ----------------  ---------------------------
B1     2       1,927 bytes       Chinese page
B2     3       4,295 bytes       Chinese page
B3     4       4,469 bytes       Quick page (WPA3 patched)
B4     5-7     15,877 bytes      Chinese pages + sta_config
B5     8       3,852 bytes       Station page
B6     9-13    9,170 bytes       index.html, do_cmd.html, mb.html, fast.html
B7     14-17   3,478 bytes       Chinese pages
B8     18      5,102 bytes       Chinese page
B9     19-20   3,660 bytes       Chinese pages
B10    21      2,014 bytes       404 error page
B11    22      4,372 bytes       (unknown)
...
```

### Recommended merge: slots 11-12 (mb.html + fast.html)

Slots 11 and 12 are contiguous:

| Slot | Offset(hex) | Size   | Page                | Needed by USR? |
|------|-------------|--------|---------------------|------------------|
| 11   | 0x1fb59b    | 3,806  | mb.html             | YES -> replace   |
| 12   | 0x1fc479    | 1,866  | fast.html           | YES -> replace   |
| Total|             | 5,672  |                     |                  |

This gives ~5.7 KB of compressed space.  If USR fits within that,
great.  Otherwise extend to include slot 9 (index.html) -> **8,011 bytes**
or slot 10 (do_cmd.html) -> **8,598 bytes**.

Since we must keep stock login (index.html) and POST handler (do_cmd.html),
we merge only slots 11-12: **5,672 bytes**.

### Implementation

The `patch_join.py` scans for LZMA markers (`\x5d\x00\x00`) and records
each slot's `(offset, size)`.  The implementation will:

1. Decompress slots 11 and 12 to find original content.
2. Merge the content into a single USR page.
3. Compress the USR page using the **same LZMA properties** as slot 11.
   The resulting compressed size must be <= 5,672 bytes.
4. Write the compressed USR page at slot 11's original offset.
5. Zero out slot 12 (or fill with compressed padding).
6. Register `usr.html` in the string table and parallel array.

### Byte patches needed

| Action                          | Slot | Offset(hex) | Value |
|---------------------------------|------|-------------|-------|
| Patch USR page                | 11   | 0x1fb59b    | Compressed USR HTML |
| Zero fill slot 12               | 12   | 0x1fc479    | 0xFF -> 0x00 |
| Add `usr.html` to string tbl  | .rodata | ~0x1b7f20 | New string entry |
| Add (offset, size) entry        | .rodata | table     | Point to slot 11 |

## 5. What we know (uncertain)

- The exact structure of the `(offset, size)` parallel array.
  We know it exists and is indexed by slot number, but we have not
  found the exact code that loads it.  The array is likely initialized
  at startup from a static table in the `.rodata` section.
- We have not yet found the function that handles HTTP file uploads
  (for the firmware update page), though strings reference it.

## 6. References

- `tools/device/set_sta.py` — demonstrates the `do_cmd.html` POST pattern
- `tools/device/set_jobs.py` — another example using the same pattern
- `dumps/backup_2026-12-14/settings.txt` — extracted settings as `addCfg()` lines
- `dumps/backup_2026-12-14/web/index.html` — stock landing page with login
- `dumps/backup_2026-12-14/web/do_cmd.html` — the POST endpoint page
- `build/pages.txt` — per-slot (offset, size) table (41 slots)
- `docs/firmware_skill.md` — comprehensive firmware modification techniques

## 7. Name-to-slot code (read from the firmware 2026-12-15)

Addresses are virtual addresses in the unpacked image (load 0x80000400, file offset = VA - 0x80000400).

**File table** at 0x80217794: 28-byte entries, ends at a zero name pointer. Fields (words):
`[0]` name string pointer, `[1]` page handler function, `[2]` compressed size, `[3]` flags (1 = LZMA page, 3 = LZMA script, 7 = image), `[4..5]` zero, `[6]` filled in at run time with the data offset.
The word before the table (0x80217790) holds the data base, 0x801f3068 = image offset 0x1f2c68.

**Where the data is:** there is no offset column. The data of an entry is `base + sum of the sizes of all entries before it`. So changing one size moves every later page. Rule for patches: keep each entry's size, or move bytes between neighbours so the sum stays (set one size to 0 and give it to the neighbour).

**Lookup** `0x80009a8c` (called from 0x80009d60, the GET handler): walks the table, skips leading `/` of each entry name, compares with the request path (`EN/fast.html` style, full path) and adds up sizes on the way. No match falls to a not-found path.
**Load** `0x800098c0`: reads the 13-byte LZMA header at the data offset, refuses an unpacked size above the limit at 0x80216250 (**133,120 bytes**), allocates, decompresses. All stock pages use props `5d 00 00 01 00` (lc3 lp0 pb2, dict 64 KB).
**Serve** (0x80009d88): calls the handler `entry[1](ctx, page_buffer)`, then frees the buffer.

**Handlers are the fixed offsets.** A handler outputs the page in pieces with `0x8000beac(ctx, page, start, length)` and puts live values between the pieces (`0x800159d0` writes an `addCfg` line, `0x80011d0c` writes a string). The 378 and 23281 of the application page are `li a3,378` and the like inside the handler 0x8000ea54. A static page has a three-instruction handler (utils.js, 0x800102dc):
```
move a2,zero ; j 0x8000beac ; li a3,<unpacked length>
```
Entries, sizes and unpacked sizes: /EN/ap.html 4372 (20897), /EN/app_config.html 6507 (45922, data 0x2024c1), /EN/fast.html 7537 (46302), /EN/hfwds.html 3836 (37626, data 0x206725), /EN/management.html 3826, /utils.js 4889 (15054, data 0x212ec8).

### Plan for a separate `usr.html` (not applied)
1. Pick an entry to give up. `/EN/hfwds.html` (WDS page, 3836) is the likely one; the USR page is 3,976 bytes, so it needs about 140 bytes trimmed (or `/EN/ap.html`, 4372, which fits but is a live page). `/EN/fast.html` carries the WPA3 patch, do not use it.
2. Rename in place: overwrite the entry's name string with `/EN/usr.html` (12 characters, shorter than the old name; check that nothing else points at the old string).
3. Overwrite the first 12 bytes of its handler with the static three-instruction stub above, length = unpacked size of the new page.
4. Write the new LZMA stream (props `5d`, dict 65536, header size field = unpacked length) into the entry's data and pad with zeros to the old size. Sizes stay, so no other page moves.
5. Check: `check_flash.py`, decompress every entry and compare with stock, and re-read the table. Boot-loop risk: patch only these bytes, keep the image size.
The login question stays open: the stock Basic/auth check was not found in this walk, so confirm on the board that `/EN/usr.html` asks for it.
