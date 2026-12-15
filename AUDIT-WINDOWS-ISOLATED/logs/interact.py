import ctypes, ctypes.wintypes as wt, sys, time

user32 = ctypes.windll.user32
user32.SetProcessDPIAware()

INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD),
        ("time", wt.DWORD), ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
    ]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD),
        ("dwFlags", wt.DWORD), ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wt.DWORD), ("wParamL", wt.WORD), ("wParamH", wt.WORD)]


class _U(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("u", _U)]


def _send(inp):
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))


def key_unicode(ch):
    down = INPUT(type=INPUT_KEYBOARD)
    down.u.ki = KEYBDINPUT(0, ord(ch), KEYEVENTF_UNICODE, 0, None)
    _send(down)
    up = INPUT(type=INPUT_KEYBOARD)
    up.u.ki = KEYBDINPUT(0, ord(ch), KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, None)
    _send(up)
    time.sleep(0.012)


def key_vk(vk):
    down = INPUT(type=INPUT_KEYBOARD)
    down.u.ki = KEYBDINPUT(vk, 0, 0, 0, None)
    _send(down)
    up = INPUT(type=INPUT_KEYBOARD)
    up.u.ki = KEYBDINPUT(vk, 0, KEYEVENTF_KEYUP, 0, None)
    _send(up)


def click(x, y):
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.15)
    user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(0.05)
    user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)


def main():
    cmd = sys.argv[1]
    hwnd = int(sys.argv[2])
    user32.ShowWindow(hwnd, 9)
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.6)

    if cmd == "type":
        text = sys.argv[3]
        for ch in text:
            key_unicode(ch)
        print(f"TYPED {len(text)} chars")
        return

    if cmd == "click":
        x, y = int(sys.argv[3]), int(sys.argv[4])
        click(x, y)
        print(f"CLICKED {x},{y}")
        return

    if cmd == "enter":
        key_vk(0x0D)
        print("ENTER")
        return

    if cmd == "clicktype":
        x, y = int(sys.argv[3]), int(sys.argv[4])
        text = sys.argv[5]
        click(x, y)
        time.sleep(0.35)
        for ch in text:
            key_unicode(ch)
        print(f"CLICKED {x},{y} + TYPED {len(text)}")
        return

    if cmd == "clear":
        x, y = int(sys.argv[3]), int(sys.argv[4])
        click(x, y)
        time.sleep(0.35)
        # Ctrl+A then Delete
        user32.keybd_event(0x11, 0, 0, 0)
        user32.keybd_event(0x41, 0, 0, 0)
        user32.keybd_event(0x41, 0, 2, 0)
        user32.keybd_event(0x11, 0, 2, 0)
        time.sleep(0.15)
        key_vk(0x2E)
        print(f"CLEARED field at {x},{y}")
        return


main()
