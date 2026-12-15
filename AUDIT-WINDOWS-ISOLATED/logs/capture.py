import ctypes, ctypes.wintypes as wt, sys, struct, os, zlib

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

user32.SetProcessDPIAware()

SRCCOPY = 0x00CC0020
BI_RGB = 0
DIB_RGB_COLORS = 0


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG),
        ("biPlanes", wt.WORD), ("biBitCount", wt.WORD), ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD), ("biXPelsPerMeter", wt.LONG), ("biYPelsPerMeter", wt.LONG),
        ("biClrUsed", wt.DWORD), ("biClrImportant", wt.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wt.DWORD * 3)]


def enum_windows(include_hidden=False):
    out = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def cb(hwnd, lparam):
        if not include_hidden and not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n == 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        r = wt.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        w, h = r.right - r.left, r.bottom - r.top
        if w > 200 and h > 200:
            pid = wt.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            out.append((hwnd, pid.value, buf.value, r.left, r.top, w, h))
        return True

    user32.EnumWindows(cb, 0)
    return out


def grab(x, y, w, h):
    hdc = user32.GetDC(0)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mdc, bmp)
    gdi32.BitBlt(mdc, 0, 0, w, h, hdc, x, y, SRCCOPY)
    data, stride = _extract(mdc, bmp, w, h)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mdc)
    user32.ReleaseDC(0, hdc)
    return data, stride


def grab_window(hwnd, w, h):
    """PrintWindow with PW_RENDERFULLCONTENT (2) -> captures occluded windows."""
    hdc = user32.GetDC(0)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mdc, bmp)
    ok = user32.PrintWindow(hwnd, mdc, 2)
    if not ok:
        ok = user32.PrintWindow(hwnd, mdc, 0)
    data, stride = _extract(mdc, bmp, w, h)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mdc)
    user32.ReleaseDC(0, hdc)
    return data, stride, ok


def _extract(mdc, bmp, w, h):
    bi = BITMAPINFO()
    bi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.bmiHeader.biWidth = w
    bi.bmiHeader.biHeight = -h          # top-down
    bi.bmiHeader.biPlanes = 1
    bi.bmiHeader.biBitCount = 32
    bi.bmiHeader.biCompression = BI_RGB

    stride = w * 4
    size = stride * h
    buf = ctypes.create_string_buffer(size)
    gdi32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bi), DIB_RGB_COLORS)
    return buf.raw, stride


def write_png(path, data, w, h, stride):
    """data is top-down BGRA. Write a lossless PNG using only stdlib."""
    raw = bytearray()
    for r in range(h):
        base = r * stride
        raw.append(0)                      # filter type 0 (None)
        line = bytearray()
        for c in range(w):
            o = base + c * 4
            line += data[o + 2:o + 3]      # R
            line += data[o + 1:o + 2]      # G
            line += data[o:o + 1]          # B
        raw += line

    def chunk(tag, payload):
        return (struct.pack(">I", len(payload)) + tag + payload
                + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)   # 8-bit RGB
    idat = zlib.compress(bytes(raw), 6)
    with open(path, "wb") as f:
        f.write(sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))


def write_bmp(path, data, w, h, stride):
    """data is top-down BGRA. BMP files are bottom-up, so reverse row order."""
    row_pad = (4 - (w * 3) % 4) % 4
    rows = []
    for r in range(h):
        base = r * stride
        line = bytearray()
        for c in range(w):
            o = base + c * 4
            line += data[o:o + 3]
        line += b"\x00" * row_pad
        rows.append(bytes(line))
    rows.reverse()
    body = b"".join(rows)
    fh = struct.pack("<2sIHHI", b"BM", 14 + 40 + len(body), 0, 0, 54)
    ih = struct.pack("<IiiHHIIiiII", 40, w, h, 1, 24, 0, len(body), 2835, 2835, 0, 0)
    with open(path, "wb") as f:
        f.write(fh + ih + body)


def save(path, data, w, h, stride):
    if path.lower().endswith(".png"):
        write_png(path, data, w, h, stride)
    else:
        save(path, data, w, h, stride)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    if cmd == "list":
        for hwnd, pid, title, x, y, w, h in enum_windows(True):
            print(f"HWND={hwnd} | PID={pid} | POS={x},{y} | SIZE={w}x{h} | TITLE={title}")
        return

    if cmd == "crop":
        hwnd = int(sys.argv[2])
        out = sys.argv[3]
        cx, cy, cw, ch, sc = (int(v) for v in sys.argv[4:9])
        r = wt.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        W, H = r.right - r.left, r.bottom - r.top
        data, stride, ok = grab_window(hwnd, W, H)
        # nearest-neighbour upscale of the sub-rect
        nw, nh = cw * sc, ch * sc
        buf = bytearray(nw * nh * 4)
        for y in range(nh):
            sy = cy + y // sc
            if sy < 0 or sy >= H:
                continue
            srow = sy * stride
            drow = y * nw * 4
            for x in range(nw):
                sx = cx + x // sc
                if sx < 0 or sx >= W:
                    continue
                so = srow + sx * 4
                do = drow + x * 4
                buf[do:do + 4] = data[so:so + 4]
        save(out, bytes(buf), nw, nh, nw * 4)
        print(f"OK crop {cw}x{ch} x{sc} -> {nw}x{nh} printwindow={ok} -> {out} bytes={os.path.getsize(out)}")
        return

    if cmd == "show":
        hwnd = int(sys.argv[2])
        x, y, w, h = (int(v) for v in sys.argv[3:7])
        user32.ShowWindow(hwnd, 9)          # SW_RESTORE
        user32.MoveWindow(hwnd, x, y, w, h, True)
        user32.SetForegroundWindow(hwnd)
        r = wt.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        print(f"OK restored/moved hwnd={hwnd} -> POS={r.left},{r.top} SIZE={r.right-r.left}x{r.bottom-r.top}")
        return

    if cmd == "pid":
        want = int(sys.argv[2])

        @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
        def cb(hwnd, lparam):
            pid = wt.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value != want:
                return True
            n = user32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(max(n + 1, 2))
            user32.GetWindowTextW(hwnd, buf, n + 1)
            r = wt.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            vis = user32.IsWindowVisible(hwnd)
            cls = ctypes.create_unicode_buffer(256)
            user32.GetClassNameW(hwnd, cls, 256)
            print(f"HWND={hwnd} | VIS={vis} | POS={r.left},{r.top} | SIZE={r.right-r.left}x{r.bottom-r.top} | CLASS={cls.value} | TITLE={buf.value}")
            return True

        user32.EnumWindows(cb, 0)
        return

    if cmd == "hwnd":
        hwnd = int(sys.argv[2])
        out = sys.argv[3]
        r = wt.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        w, h = r.right - r.left, r.bottom - r.top
        data, stride, ok = grab_window(hwnd, w, h)
        save(out, data, w, h, stride)
        print(f"OK hwnd={hwnd} printwindow={ok} size={w}x{h} -> {out} bytes={os.path.getsize(out)}")
        return

    if cmd == "window":
        key = sys.argv[2]
        out = sys.argv[3]
        hits = [e for e in enum_windows(True) if key.lower() in e[2].lower()]
        if not hits:
            print("NO_WINDOW_MATCH")
            return
        hwnd, pid, title, x, y, w, h = hits[0]
        data, stride, ok = grab_window(hwnd, w, h)
        save(out, data, w, h, stride)
        print(f"OK pid={pid} printwindow={ok} title={title} size={w}x{h} -> {out} bytes={os.path.getsize(out)}")
        return

    if cmd == "screen":
        out = sys.argv[2]
        w = user32.GetSystemMetrics(0)
        h = user32.GetSystemMetrics(1)
        data, stride = grab(0, 0, w, h)
        save(out, data, w, h, stride)
        print(f"OK full screen {w}x{h} -> {out} bytes={os.path.getsize(out)}")
        return


main()


