"""X11 shortcut and one-shot AT-SPI editor reservations. Private NDJSON over stdio."""
import ctypes as c
import hashlib
import json
import os
import select
import time
import uuid

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib
    Atspi.set_timeout(180, 300)
    if Atspi.init() != 0 or Atspi.get_desktop(0) is None:
        Atspi = None
except (ImportError, ValueError, RuntimeError):
    Atspi = None


def send(**message):
    print(json.dumps(message), flush=True)


# XEvent occupies 24 longs on both 32- and 64-bit Xlib.
class KeyEvent(c.Structure):
    _fields_ = [
        ("type", c.c_int), ("serial", c.c_ulong), ("synthetic", c.c_int),
        ("display", c.c_void_p), ("window", c.c_ulong), ("root", c.c_ulong),
        ("subwindow", c.c_ulong), ("time", c.c_ulong), ("coords", c.c_int * 4),
        ("state", c.c_uint), ("code", c.c_uint),
    ]


class FocusEvent(c.Structure):
    _fields_ = KeyEvent._fields_[:5] + [("mode", c.c_int), ("detail", c.c_int)]


class Event(c.Union):
    _fields_ = [("key", KeyEvent), ("focus", FocusEvent), ("padding", c.c_long * 24)]


x = c.CDLL("libX11.so.6")
x.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(x.XOpenDisplay(None))
if not display:
    raise SystemExit(1)
root = x.XDefaultRootWindow(display)
pid_atom = x.XInternAtom(display, b"_NET_WM_PID", False)
escape = x.XKeysymToKeycode(display, x.XStringToKeysym(b"Escape"))
x_error = False


@c.CFUNCTYPE(c.c_int, c.c_void_p, c.c_void_p)
def on_error(*_):
    # A window can disappear mid-query, or the window manager may own this chord.
    global x_error
    x_error = True
    return 0


x.XSetErrorHandler(on_error)


def focus():
    window, revert = c.c_ulong(), c.c_int()
    x.XGetInputFocus(display, c.byref(window), c.byref(revert))
    return window.value


def window_pid(window):
    if window <= 1:
        return None
    kind, size, count, after = c.c_ulong(), c.c_int(), c.c_ulong(), c.c_ulong()
    data = c.POINTER(c.c_ulong)()
    result = x.XGetWindowProperty(display, window, pid_atom, 0, 1, False, 6,  # XA_CARDINAL
                                  c.byref(kind), c.byref(size), c.byref(count),
                                  c.byref(after), c.byref(data))
    try:
        if result == 0 and kind.value == 6 and size.value == 32 and count.value == 1 and data:
            return data[0]
    finally:
        if data:
            x.XFree(data)


def snapshot(app, pid):
    # Ask the app for its single focused control. Never enumerate document text.
    match = Atspi.CollectionMatchType.ALL
    rule = Atspi.MatchRule.new(Atspi.StateSet.new([Atspi.StateType.FOCUSED]), match,
                               {}, match, [], match, [], match, False)
    fields = app.get_matches(rule, Atspi.CollectionSortOrder.CANONICAL, 2, True)
    if len(fields) != 1:
        return None
    field = fields[0]
    field.clear_cache()
    state = field.get_state_set()
    s = Atspi.StateType
    if (field.get_process_id() != pid or field.get_role() not in (Atspi.Role.ENTRY, Atspi.Role.TEXT)
            or not {"Text", "EditableText"}.issubset(field.get_interfaces())
            or not all(state.contains(k) for k in (s.FOCUSED, s.EDITABLE, s.ENABLED, s.SHOWING))
            or any(state.contains(k) for k in (s.DEFUNCT, s.STALE, s.READ_ONLY))
            or any("password" in v.lower() for v in field.get_attributes().values())):
        return None
    # EditableText has no atomic range replacement. Never delete a selection.
    size, position = field.get_character_count(), field.get_caret_offset()
    if not 0 <= position <= size <= 1_000_000 or field.get_n_selections() != 0:
        return None
    value = Atspi.Text.get_text(field, 0, -1)
    if len(value) != size:
        return None
    return field, position, state.contains(s.MULTI_LINE), hashlib.sha256(value.encode()).digest()


def drain_notifications():
    # AT-SPI queues app-specific changes while the helper sleeps on X11/stdin.
    context = GLib.MainContext.default()
    end = time.monotonic() + 0.1
    while context.pending():
        if time.monotonic() >= end:
            return False
        context.iteration(False)
    return True


class Reservation:
    events = ("object:state-changed:focused", "object:text-selection-changed",
              "object:text-caret-moved")

    def __init__(self):
        self.window = focus()
        self.token = uuid.uuid4().hex
        self.invalid = False
        self.listeners = []
        self.observing = False

    def bind(self):
        pid = window_pid(self.window)
        if not Atspi or not pid or pid == os.getppid():
            return None
        desktop = Atspi.get_desktop(0)
        end = time.monotonic() + 0.35
        for index in range(desktop.get_child_count()):
            if time.monotonic() > end:
                return None
            app = desktop.get_child_at_index(index)
            if app and app.get_process_id() == pid:
                self.app = app
                break
        else:
            return None
        self.pid = pid
        x.XSelectInput(display, self.window, 1 << 21)  # FocusChangeMask
        self.observing = True
        self.before = snapshot(self.app, self.pid)
        if not self.before:
            return None
        # A focus or selection excursion invalidates the target even if restored.
        observer = Atspi.EventListener.new(self.changed)
        for event in self.events:
            if not observer.register_with_app(event, [], self.app):
                return None
            self.listeners.append((observer, event))
        if focus() != self.window or time.monotonic() > end:
            return None
        return {"token": self.token, "app": self.app.get_name() or "Application"}

    def changed(self, event, *_):
        # A passive X11 grab can blur and refocus the same control on repeat.
        # Watch real window departures separately, plus focus on any other field.
        if event.type == "object:state-changed:focused":
            if event.detail1 and event.source != self.before[0]:
                self.invalid = True
        elif event.source == self.before[0]:
            self.invalid = True

    def close(self):
        self.invalid = True
        if self.observing:
            x.XSelectInput(display, self.window, 0)
            self.observing = False
        for observer, event in self.listeners:
            observer.deregister(event)
        self.listeners = []

    def insert(self, text, deadline, pump):
        if (self.invalid or self.window != focus() or self.pid != window_pid(self.window)
                or self.before != snapshot(self.app, self.pid)):
            return False
        field, position, multiline, _ = self.before
        if not multiline and any(ch in text for ch in "\r\n\t"):
            return False
        if not drain_notifications() or self.window != focus():
            return False
        pump()  # Escape or a window change during the editor query wins.
        if self.invalid or time.time() * 1000 >= deadline or select.select([0], [], [], 0)[0]:
            return False
        # Single editor operation, no paste, keystrokes or retries. GTK uses UTF-8 bytes.
        return field.insert_text(position, text, len(text.encode()))


def set_grab(code, mask, enabled):
    for locks in (0, 2, 16, 18):  # Caps Lock and Num Lock
        if enabled:
            x.XGrabKey(display, code, mask | locks, root, False, 1, 1)
        else:
            x.XUngrabKey(display, code, mask | locks, root)


def grab(code, mask):
    global x_error
    if not code:
        return False
    x_error = False
    set_grab(code, mask, True)
    x.XSync(display, False)
    if x_error:
        ungrab(code)
        return False
    return True


def ungrab(code):
    if code:
        x.XUngrabKey(display, code, 1 << 15, root)  # AnyModifier
        x.XSync(display, False)


class Shortcut:
    trigger = mask = 0
    active = held = reserved = escape_grab = False
    target = None

    def clear(self):
        if self.target:
            self.target.close()
            self.target = None

    def capture(self):
        self.clear()
        if Atspi and drain_notifications():
            self.target = Reservation()
            try:
                result = self.target.bind()
                if result:
                    return result
            except GLib.Error:
                pass
            self.clear()
        return None

    def sync_escape(self):
        needed = self.active or self.held
        if self.escape_grab == needed:
            return
        if needed:
            if not grab(escape, 0):
                self.cancel("interrupted")
                return
            if self.mask:
                set_grab(escape, self.mask, True)
                x.XFlush(display)
        else:
            ungrab(escape)
        self.escape_grab = needed

    def cancel(self, event):
        self.held = self.active = False
        self.sync_escape()
        send(event=event)
        self.clear()

    def configure(self, chord):
        key = chord["key"] if chord else ""
        symbol = ord(key) if len(key) == 1 else x.XStringToKeysym(key.encode())
        code = x.XKeysymToKeycode(display, symbol) if symbol else 0
        mask = chord["mask"] if chord else 0
        if (code, mask) == (self.trigger, self.mask):
            return
        if self.held:
            self.cancel("interrupted")
        ungrab(self.trigger)
        self.trigger = code if grab(code, mask) else 0
        self.mask = mask
        self.reserved = False

    def command(self, message):
        op = message["op"]
        if op == "active":
            self.active = message["active"]
            return self.sync_escape()
        if op == "release":
            if self.target and message["token"] == self.target.token:
                self.clear()
            return
        result = None
        if op == "configure":
            self.configure(message["shortcut"])
        if op in ("configure", "status"):
            result = {"available": True, "shortcut": bool(self.trigger),
                      "accessibility": Atspi is not None}
        elif op == "capture":
            result = self.capture()
        elif op == "insert":
            result = False
            if self.target and self.target.token == message["token"]:
                target = self.target
                try:
                    result = target.insert(message["text"], message["deadline"], self.pump)
                except GLib.Error:
                    pass
                finally:
                    if self.target is target:
                        self.clear()
        send(id=message["id"], result=result)

    def pump(self):
        event = Event()
        while x.XPending(display):
            x.XNextEvent(display, c.byref(event))
            if event.key.type == 2 and not event.key.synthetic:  # KeyPress
                self.press(event.key.code)
            if (event.focus.type == 10 and event.focus.mode in (0, 3) and self.target
                    and self.target.window == event.focus.window):  # FocusOut, not a grab
                self.target.invalid = True

    def reserve_repeats(self, held):
        # A modifier can be released before Space. Until the physical trigger
        # comes up, also swallow its repeats under subsets of the original chord.
        self.reserved = held
        mask = self.mask
        while mask:
            mask = (mask - 1) & self.mask
            set_grab(self.trigger, mask, held)
        x.XFlush(display)

    def press(self, code):
        # Release X11's implicit full keyboard grab immediately. Other typing
        # and app switching must continue to reach the original desktop.
        x.XUngrabKeyboard(display, 0)
        x.XFlush(display)
        if code == escape and (self.active or self.held):
            self.cancel("escape")
        elif code == self.trigger and not self.reserved:
            self.held = True
            self.reserve_repeats(True)
            self.sync_escape()
            if self.held:
                send(event="down", target=None if self.active else self.capture())

    def check_release(self):
        # Only check the reserved physical key and its modifiers while held.
        bitmap = (c.c_ubyte * 32)()
        x.XQueryKeymap(display, bitmap)
        if not bitmap[self.trigger // 8] & (1 << (self.trigger % 8)):
            self.reserve_repeats(False)
        state = (c.c_ubyte * 32)()
        x.XkbGetState(display, 0x100, state)  # XkbUseCoreKbd, effective mods at byte 6
        if self.held and (not self.reserved or state[6] & self.mask != self.mask):
            self.held = False
            send(event="up")
            self.sync_escape()


def run():
    shortcut = Shortcut()
    buffer = bytearray()
    fd = x.XConnectionNumber(display)
    while True:
        shortcut.pump()
        if shortcut.reserved:
            shortcut.check_release()
        if x.XPending(display):
            continue
        ready, _, _ = select.select([fd, 0], [], [], 0.012 if shortcut.reserved else None)
        if 0 in ready and fd not in ready:
            data = os.read(0, 65536)
            if not data:
                return
            buffer.extend(data)
            while b"\n" in buffer:
                line, _, buffer = buffer.partition(b"\n")
                shortcut.command(json.loads(line))


if __name__ == "__main__":
    run()
