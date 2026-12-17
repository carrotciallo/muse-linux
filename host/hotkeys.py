#!/usr/bin/env python3
"""Evdev global shortcut listener for Linux/Wayland.

Reads keyboard devices (read-only, no grab) so shortcuts work even when
Electron's globalShortcut is unavailable under Wayland. Configuration is
pushed as JSON lines on stdin; events are emitted as JSON lines on stdout.
"""
import json
import os
import selectors
import sys
import threading
import time

try:
    import evdev
    from evdev import ecodes
except Exception as exc:  # pragma: no cover
    sys.stderr.write("evdev unavailable: %s\n" % exc)
    sys.exit(2)

KEY = ecodes
CTRL = {KEY.KEY_LEFTCTRL, KEY.KEY_RIGHTCTRL}
ALT = {KEY.KEY_LEFTALT, KEY.KEY_RIGHTALT}
SHIFT = {KEY.KEY_LEFTSHIFT, KEY.KEY_RIGHTSHIFT}
SUPER = {KEY.KEY_LEFTMETA, KEY.KEY_RIGHTMETA}
MODS = {"ctrl": CTRL, "alt": ALT, "shift": SHIFT, "super": SUPER}

lock = threading.Lock()
config = {"lanes": {}, "combos": {}}
config_ver = 0
stop = False


def emit(obj):
    try:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def parse_token(tok):
    t = tok.strip().lower()
    aliases = {
        "control": "ctrl", "ctrl": "ctrl", "commandorcontrol": "ctrl", "cmd": "ctrl",
        "alt": "alt", "option": "alt", "shift": "shift", "super": "super", "meta": "super", "win": "super",
    }
    if t in aliases:
        return ("mod", aliases[t])
    if t == "space":
        return ("key", KEY.KEY_SPACE)
    if t in ("esc", "escape"):
        return ("key", KEY.KEY_ESC)
    if t in ("enter", "return"):
        return ("key", KEY.KEY_ENTER)
    if t == "tab":
        return ("key", KEY.KEY_TAB)
    if t == "backspace":
        return ("key", KEY.KEY_BACKSPACE)
    name = "KEY_" + t.upper().replace("-", "_")
    code = ecodes.ecodes.get(name)
    if code is not None:
        return ("key", code)
    if len(tok) == 1:
        code = ecodes.ecodes.get("KEY_" + tok.upper())
        if code is not None:
            return ("key", code)
    return None


def parse_chord(text):
    if not isinstance(text, str):
        return None
    parts = [p for p in text.split("+") if p.strip()]
    if not parts:
        return None
    key = None
    mods = set()
    for p in parts:
        parsed = parse_token(p)
        if not parsed:
            return None
        kind, val = parsed
        if kind == "mod":
            mods.add(val)
        elif key is None:
            key = val
        else:
            return None
    if key is None:
        return None
    return mods, key


def parse_custom(value):
    if not isinstance(value, str) or not value.startswith("custom:"):
        return None
    return parse_chord(value[len("custom:"):])


PRESETS = {
    "ctrlAltSpace": "Ctrl+Alt+Space",
    "ctrlShiftSpace": "Ctrl+Shift+Space",
    "altShiftSpace": "Alt+Shift+Space",
    "ctrlAltShiftSpace": "Ctrl+Alt+Shift+Space",
}

combos = {}
active = set()
last_double = {}
press_state = {}


def refresh_combos():
    global combos
    new = {}
    lanes = config.get("lanes") or {}
    for lane in ("quickAccess", "voiceCall"):
        val = lanes.get(lane)
        if not val or val == "none":
            continue
        chord = None
        if isinstance(val, str) and val.startswith("custom:"):
            chord = parse_chord(val[7:])
        elif isinstance(val, str):
            chord = parse_chord(PRESETS.get(val, val))
        if chord:
            new[lane] = (chord[0], chord[1])
    combos = new
    emit({"type": "ready", "combos": sorted(new.keys())})


def has_mod(mod, pressed):
    return bool(MODS[mod] & pressed)


def on_key(code, value):
    if value == 2:
        return
    if value == 1:
        press_state[code] = True
    elif value == 0:
        press_state.pop(code, None)
    lanes = config.get("lanes") or {}
    hold = lanes.get("dictation") or lanes.get("pushToTalk")
    toggle = lanes.get("dictationToggle")
    now = time.monotonic()

    def double_tap(which):
        last = last_double.get(which)
        last_double[which] = now
        return last is not None and (now - last) <= 0.38

    if code == KEY.KEY_RIGHTCTRL:
        if value == 1:
            if hold == "holdRightControl":
                emit({"lane": "dictation", "phase": "press"})
            elif hold == "doubleTapRightControl" and double_tap("dictation"):
                emit({"lane": "dictation", "phase": "toggle"})
            if toggle == "holdRightControl":
                emit({"lane": "dictationToggle", "phase": "toggle"})
            elif toggle == "doubleTapRightControl" and double_tap("toggle"):
                emit({"lane": "dictationToggle", "phase": "toggle"})
        elif value == 0 and hold == "holdRightControl":
            emit({"lane": "dictation", "phase": "release"})
        return
    if code == KEY.KEY_RIGHTALT:
        if value == 1:
            if hold == "holdRightAlt":
                emit({"lane": "dictation", "phase": "press"})
            if toggle == "holdRightAlt":
                emit({"lane": "dictationToggle", "phase": "toggle"})
        elif value == 0 and hold == "holdRightAlt":
            emit({"lane": "dictation", "phase": "release"})
        return

    pressed = set(press_state.keys())
    if value == 1:
        for lane, (mods, key) in combos.items():
            if code == key and lane not in active and all(has_mod(m, pressed) for m in mods):
                active.add(lane)
                emit({"lane": lane, "phase": "trigger"})
    elif value == 0:
        for lane, (_mods, key) in combos.items():
            if code == key:
                active.discard(lane)
    # key release of modifiers also clears combo latch if chord key somehow not seen
    if value == 0 and code in (CTRL | ALT | SHIFT | SUPER):
        active.clear()


def is_keyboard(dev):
    try:
        name = (dev.name or "").lower()
        if any(x in name for x in ("ydotoold", "ydotool", "wtype", "uinput", "virtual", "keyd")):
            return False
        caps = dev.capabilities(absinfo=False)
        keys = set(caps.get(ecodes.EV_KEY, []))
        return KEY.KEY_A in keys and KEY.KEY_SPACE in keys and KEY.KEY_ENTER in keys
    except Exception:
        return False


def stdin_thread():
    global config, config_ver, stop
    while not stop:
        line = sys.stdin.readline()
        if not line:
            break
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        if msg.get("type") == "config":
            with lock:
                config = msg
                config_ver += 1
        elif msg.get("type") == "stop":
            stop = True
            break
    stop = True


def main():
    devices = {}
    selectors_map = selectors.DefaultSelector()
    for path in evdev.util.list_devices():
        try:
            dev = evdev.InputDevice(path)
        except Exception:
            continue
        if is_keyboard(dev):
            try:
                os.set_blocking(dev.fd, False)
                devices[dev.fd] = dev
                selectors_map.register(dev, selectors.EVENT_READ)
            except Exception:
                try:
                    dev.close()
                except Exception:
                    pass
        else:
            try:
                dev.close()
            except Exception:
                pass
    threading.Thread(target=stdin_thread, daemon=True).start()
    emit({"type": "devices", "count": len(devices), "names": [d.name for d in devices.values()]})
    refresh_combos()
    last_ver = config_ver
    last_scan = time.monotonic()
    while not stop:
        try:
            events = selectors_map.select(timeout=0.5)
        except Exception:
            break
        for key, _mask in events:
            dev = key.fileobj
            try:
                for ev in dev.read():
                    if ev.type == ecodes.EV_KEY:
                        with lock:
                            on_key(ev.code, ev.value)
            except BlockingIOError:
                pass
            except OSError:
                try:
                    selectors_map.unregister(dev)
                    devices.pop(dev.fd, None)
                    dev.close()
                except Exception:
                    pass
        with lock:
            ver = config_ver
        if ver != last_ver:
            last_ver = ver
            with lock:
                cfg = json.loads(json.dumps(config))
            refresh_combos()
        if time.monotonic() - last_scan > 5:
            last_scan = time.monotonic()
            try:
                for path in evdev.util.list_devices():
                    if len(devices) == 0:
                        dev = evdev.InputDevice(path)
                        if is_keyboard(dev):
                            os.set_blocking(dev.fd, False)
                            devices[dev.fd] = dev
                            selectors_map.register(dev, selectors.EVENT_READ)
                            emit({"type": "devices", "count": len(devices)})
                        else:
                            dev.close()
            except Exception:
                pass


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
