"""Small synthetic GTK editor for the isolated Xvfb integration test."""
import json
import sys
import time
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

window = Gtk.Window(title="Synthetic dictation test")
window.connect("destroy", Gtk.main_quit)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
window.add(box)
fields = [Gtk.Entry(), Gtk.Entry(), Gtk.Entry(), Gtk.TextView()]
for field in fields:
    box.add(field)
fields[0].set_text("One three")
fields[1].set_text("Do not touch")
fields[2].set_visibility(False)
fields[3].get_buffer().set_text("One three")
window.show_all()
window.present()
fields[0].grab_focus()
fields[0].set_position(4)
edits = []
fields[0].connect("changed", lambda *_: edits.append(time.time_ns() // 1_000_000))


def emit(result):
    print(json.dumps(result), flush=True)


def reply(entry, measure):
    if measure:
        emit(edits)
    elif isinstance(entry, Gtk.TextView):
        buffer = entry.get_buffer()
        emit([buffer.get_text(*buffer.get_bounds(), False), buffer.props.cursor_position])
    else:
        emit([entry.get_text(), entry.get_position()])
    return GLib.SOURCE_REMOVE


def command(*args):
    line = sys.stdin.readline()
    if not line:
        Gtk.main_quit()
        return False
    data = json.loads(line)
    entry = fields[data.get("index", 0)]
    if data.get("focus"):
        entry.grab_focus()
    if "text" in data:
        entry.set_text(data["text"])
    if "position" in data:
        if isinstance(entry, Gtk.TextView):
            buffer = entry.get_buffer()
            buffer.place_cursor(buffer.get_iter_at_offset(data["position"]))
        else:
            entry.set_position(data["position"])
    if "select" in data:
        entry.select_region(*data["select"])
    # Let GTK deliver queued focus, caret and AT-SPI changes before the driver
    # takes a new reservation. The app must still reject any ambiguous target.
    GLib.idle_add(reply, entry, data.get("measure", False), priority=GLib.PRIORITY_LOW)
    return True


GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, command)
GLib.idle_add(emit, window.get_window().get_xid())
Gtk.main()
