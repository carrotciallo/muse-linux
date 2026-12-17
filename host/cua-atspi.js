// AT-SPI element tree extraction for a specific CUA target window.
'use strict';
const { spawn } = require('child_process');

const SCRIPT = `import sys, json, gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

def main():
    args = json.loads(sys.stdin.read())
    pid = int(args.get('pid') or 0)
    win = args.get('win') or {}
    wx = float(win.get('x', 0)); wy = float(win.get('y', 0))
    ww = float(win.get('width', 0)); wh = float(win.get('height', 0))
    name_q = (args.get('name') or '').lower()
    title_q = (args.get('title') or '').lower()
    max_n = int(args.get('maxElements') or 220)
    max_depth = int(args.get('maxDepth') or 60)
    desktop = Atspi.get_desktop(0)
    if not desktop:
        print(json.dumps({'ok': False, 'error': 'atspi desktop unavailable'})); return
    apps = []
    try:
        cnt = Atspi.Accessible.get_child_count(desktop) or 0
    except Exception:
        cnt = 0
    for i in range(min(cnt, 200)):
        try:
            a = Atspi.Accessible.get_child_at_index(desktop, i)
        except Exception:
            a = None
        if a is not None:
            apps.append(a)
    def proc_pid(a):
        try: return int(a.get_process_id())
        except Exception: return -1
    target = [a for a in apps if pid and proc_pid(a) == pid]
    if not target:
        for a in apps:
            try: an = (a.get_name() or '').lower()
            except Exception: an = ''
            if (name_q and (name_q in an or an in name_q)) or (title_q and title_q in an):
                target.append(a)
    if not target:
        info = []
        for a in apps[:30]:
            try: nm = a.get_name() or ''
            except Exception: nm = ''
            info.append({'name': nm, 'pid': proc_pid(a)})
        print(json.dumps({'ok': False, 'error': 'atspi app not found', 'apps': info})); return
    out = []
    seen = 0
    def inside(x, y, w, h):
        if ww <= 0 or wh <= 0: return True
        return x + w > wx - 2 and x < wx + ww + 2 and y + h > wy - 2 and y < wy + wh + 2
    def get_text(node):
        try:
            if node.is_text():
                n = node.get_character_count() or 0
                if n > 0:
                    return (node.get_text(0, min(n, 200)) or '')[:200]
        except Exception:
            pass
        return ''
    def walk(node, depth):
        nonlocal seen
        if node is None or depth > max_depth or seen >= max_n:
            return
        try: role = node.get_role_name() or ''
        except Exception: role = ''
        try: nm = node.get_name() or ''
        except Exception: nm = ''
        try: desc = node.get_description() or ''
        except Exception: desc = ''
        try: ext = node.get_extents(Atspi.CoordType.SCREEN)
        except Exception: ext = None
        ex = ey = ew = eh = 0
        if ext is not None:
            try:
                ex, ey, ew, eh = int(ext.x), int(ext.y), int(ext.width), int(ext.height)
            except Exception:
                try: ex, ey, ew, eh = int(ext[0]), int(ext[1]), int(ext[2]), int(ext[3])
                except Exception: ex = ey = ew = eh = 0
        text = get_text(node)
        actions = []
        try:
            na = node.get_n_actions() or 0
            for j in range(min(na, 8)):
                an = node.get_action_name(j)
                if an: actions.append(an)
        except Exception:
            pass
        states = []
        try:
            ss = node.get_state_set()
            for st in [Atspi.StateType.SHOWING, Atspi.StateType.VISIBLE, Atspi.StateType.ENABLED, Atspi.StateType.FOCUSED, Atspi.StateType.CHECKED, Atspi.StateType.SELECTED, Atspi.StateType.EDITABLE]:
                try:
                    if ss is not None and ss.contains(st):
                        states.append(st.value_nick if hasattr(st, 'value_nick') else str(st))
                except Exception:
                    pass
        except Exception:
            pass
        visible = 'showing' in states or (not states and (ew > 0 or eh > 0))
        interactive = role in ('push button', 'menu item', 'check box', 'radio button', 'text', 'entry', 'link', 'tab', 'list item', 'tree item', 'combo box', 'toggle button', 'spin button', 'slider')
        if ew > 0 and eh > 0 and (inside(ex, ey, ew, eh) or (ex == 0 and ey == 0)) and visible and role not in ('application', 'frame', 'window') and (nm or desc or text or interactive):
            seen += 1
            out.append({
                'source': 'atspi',
                'role': role,
                'name': nm[:300],
                'text': text,
                'description': desc[:300],
                'actions': actions[:8],
                'states': states[:8],
                'screen_bounds': {'x': ex, 'y': ey, 'width': ew, 'height': eh},
            })
        try: cnt = node.get_child_count() or 0
        except Exception: cnt = 0
        for i in range(min(cnt, 80)):
            if seen >= max_n: break
            try: child = node.get_child_at_index(i)
            except Exception: child = None
            if child is not None:
                walk(child, depth + 1)
    for a in target:
        walk(a, 0)
    print(json.dumps({'ok': True, 'elements': out, 'app_count': len(target)}))

try:
    main()
except Exception as e:
    print(json.dumps({'ok': False, 'error': str(e)[:300]}))
`;

async function atspiElements(args, env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('python3', ['-c', SCRIPT], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ ok: false, error: String(e && e.message || e).slice(0, 200), elements: [] });
      return;
    }
    const out = [];
    let err = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish({ ok: false, error: 'atspi timeout', elements: [] });
    }, 7000);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { if (err.length < 1500) err += c.toString('utf8'); });
    child.on('error', (e) => finish({ ok: false, error: String(e && e.message || e).slice(0, 200), elements: [] }));
    child.on('close', () => {
      const raw = Buffer.concat(out).toString('utf8').trim();
      try {
        const parsed = JSON.parse(raw || '{}');
        if (!parsed || typeof parsed !== 'object') finish({ ok: false, error: 'bad atspi output', elements: [] });
        else finish(parsed);
      } catch (e) {
        finish({ ok: false, error: (err || raw || 'bad atspi output').slice(0, 200), elements: [] });
      }
    });
    try { child.stdin.end(JSON.stringify(args)); } catch (e) { finish({ ok: false, error: String(e && e.message || e).slice(0, 200), elements: [] }); }
  });
}

function normalizeAtspi(elements, win) {
  if (!Array.isArray(elements)) return [];
  const out = [];
  for (const el of elements) {
    const sb = el.screen_bounds;
    if (!sb || !win || !(win.width > 0) || !(win.height > 0)) continue;
    const lx = sb.x - win.x;
    const ly = sb.y - win.y;
    const lw = sb.width;
    const lh = sb.height;
    const touches = sb.x + sb.width > win.x - 2 && sb.x < win.x + win.width + 2 && sb.y + sb.height > win.y - 2 && sb.y < win.y + win.height + 2;
    const reliable = !!touches && !(sb.x === 0 && sb.y === 0 && win.x !== 0 && win.y !== 0);
    const nx = Math.max(0, Math.min(1000, lx / win.width * 1000));
    const ny = Math.max(0, Math.min(1000, ly / win.height * 1000));
    const nw = Math.max(1, Math.min(1000, lw / win.width * 1000));
    const nh = Math.max(1, Math.min(1000, lh / win.height * 1000));
    out.push({
      source: 'atspi',
      role: el.role || '',
      name: el.name || '',
      text: el.text || '',
      description: el.description || '',
      actions: Array.isArray(el.actions) ? el.actions : [],
      states: Array.isArray(el.states) ? el.states : [],
      bounds_reliable: reliable,
      bounds: { x: Math.round(lx), y: Math.round(ly), width: Math.max(1, Math.round(lw)), height: Math.max(1, Math.round(lh)) },
      normalized_bounds: { x: Math.round(nx), y: Math.round(ny), width: Math.round(nw), height: Math.round(nh) },
      center: [Number((nx + nw / 2).toFixed(1)), Number((ny + nh / 2).toFixed(1))],
    });
  }
  return out;
}

module.exports = { atspiElements, normalizeAtspi };
