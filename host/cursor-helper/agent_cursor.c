/*
 * Muse computer-use overlay (Wayland layer-shell), styled after the
 * computer-use-linux indicator used by Claude Code:
 *   - white-rimmed arrowhead sprite with soft shadow and tinted fog (112x112)
 *   - top-center status pill "Muse is using your computer  <action>"
 * Adapted from computer-use-linux indicator (draw.rs/main.rs) and the
 * layer-shell patterns of cjacker/wl-find-cursor + dcaixinha/hyprlaser.
 * Click-through via empty input region. Colour: Muse blue #147DF5.
 */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <math.h>
#include <unistd.h>
#include <errno.h>
#include <poll.h>
#include <time.h>
#include <sys/mman.h>
#include <wayland-client.h>
#include <cairo/cairo.h>
#include <pango/pangocairo.h>
#include "wlr-layer-shell-unstable-v1-client-protocol.h"

#define CURSOR_SIZE 112
#define CURSOR_PX 224
#define PILL_W 560
#define PILL_H 56
#define PILL_PX_W 1120
#define PILL_PX_H 112
#define PILL_TOP 34
#define EDGE 26
#define EDGE_PX 52
#define BUBBLE_W 720
#define BUBBLE_H 48
#define BUBBLE_PX_W (BUBBLE_W * 2)
#define BUBBLE_PX_H (BUBBLE_H * 2)
#define KEYS_SHOWN 2.2
#define TINT_R (20.0f / 255.0f)
#define TINT_G (125.0f / 255.0f)
#define TINT_B (245.0f / 255.0f)

struct Output { struct wl_output *wl; char *name; int scale; struct Output *next; };
static struct wl_display *display;
static struct wl_registry *registry;
static struct wl_compositor *compositor;
static struct wl_shm *shm;
static struct zwlr_layer_shell_v1 *layer_shell;
static struct Output *outputs;
static int running = 1;

struct Buffer { struct wl_buffer *wl; uint8_t *data; int w, h; };
static void buffer_release(void *d, struct wl_buffer *wl) { (void)d; (void)wl; }
static const struct wl_buffer_listener buffer_listener = { .release = buffer_release };

static void buffer_destroy(struct Buffer *b) {
  if (b->wl) { wl_buffer_destroy(b->wl); b->wl = NULL; }
  if (b->data) { munmap(b->data, (size_t)b->w * b->h * 4); b->data = NULL; }
  b->w = 0; b->h = 0;
}
static void buffer_init(struct Buffer *b, int w, int h) {
  if (b->wl) {
    if (b->w == w && b->h == h) return;
    buffer_destroy(b);
  }
  int stride = w * 4, size = stride * h;
  int fd = memfd_create("muse-cursor", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, size) < 0) { perror("memfd"); exit(1); }
  b->data = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (b->data == MAP_FAILED) { perror("mmap"); exit(1); }
  struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, size);
  b->wl = wl_shm_pool_create_buffer(pool, 0, w, h, stride, WL_SHM_FORMAT_ARGB8888);
  wl_buffer_add_listener(b->wl, &buffer_listener, b);
  wl_shm_pool_destroy(pool);
  close(fd);
  memset(b->data, 0, size);
  b->w = w; b->h = h;
}

struct Panel {
  struct wl_surface *surface;
  struct zwlr_layer_surface_v1 *layer;
  struct wl_region *input;
  struct Output *output;
  struct Buffer buf;
  int lw, lh, cur_lw, cur_lh;
  const char *ns;
  uint32_t anchor;
  int configured;
  int attached;
  int dirty;
  int margin_left, margin_top, margin_right, margin_bottom;
};
static struct Panel cursor_panel = { .lw = CURSOR_SIZE, .lh = CURSOR_SIZE, .ns = "muse-agent-cursor", .anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT };
static struct Panel pill_panel = { .lw = PILL_W, .lh = PILL_H, .ns = "muse-agent-status", .anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT };
static struct Panel edge_panels[4];
static const char *edge_names[4] = { "muse-agent-edge-top", "muse-agent-edge-bottom", "muse-agent-edge-left", "muse-agent-edge-right" };
static struct Panel bubble_panel = { .lw = BUBBLE_W, .lh = BUBBLE_H, .ns = "muse-agent-bubble" };
static struct Output *active_out = NULL;
static double last_lx = 0, last_ly = 0;
static int last_sw = 0, last_sh = 0, has_cursor_pos = 0;
static int cursor_drawn = 0;
static char status_label[96] = "looking at the screen";
static int cursor_visible = 0;
static int bubble_mode = 0; /* 0 none, 1 keys, 2 text */
static char *bubble_keys[4];
static int bubble_key_count = 0;
static char *bubble_text = NULL;
static double bubble_started = 0;
static int bubble_last_blink = -1;
static int bubble_last_alpha = -1;

static void panel_commit(struct Panel *p) {
  if (!p->surface || !p->configured || !p->buf.wl) return;
  if (p->dirty || !p->attached) {
    wl_surface_attach(p->surface, p->buf.wl, 0, 0);
    p->attached = 1;
    p->dirty = 0;
  }
  wl_surface_damage_buffer(p->surface, 0, 0, p->buf.w, p->buf.h);
  wl_surface_commit(p->surface);
  wl_display_flush(display);
}
static void panel_destroy(struct Panel *p) {
  if (p->layer) { zwlr_layer_surface_v1_destroy(p->layer); p->layer = NULL; }
  if (p->surface) { wl_surface_destroy(p->surface); p->surface = NULL; }
  if (p->input) { wl_region_destroy(p->input); p->input = NULL; }
  buffer_destroy(&p->buf);
  p->output = NULL; p->configured = 0; p->attached = 0; p->cur_lw = 0; p->cur_lh = 0;
}
static void panel_configure(void *data, struct zwlr_layer_surface_v1 *layer, uint32_t serial, uint32_t w, uint32_t h) {
  (void)w; (void)h; struct Panel *p = data;
  zwlr_layer_surface_v1_ack_configure(layer, serial);
  p->configured = 1;
  panel_commit(p);
}
static void panel_closed(void *data, struct zwlr_layer_surface_v1 *layer) {
  (void)layer; struct Panel *p = data; p->configured = 0;
}
static const struct zwlr_layer_surface_v1_listener layer_listener = { .configure = panel_configure, .closed = panel_closed };

static void panel_ensure(struct Panel *p, struct Output *out) {
  if (p->surface && p->output == out && p->cur_lw == p->lw && p->cur_lh == p->lh) return;
  if (p->surface) {
    panel_destroy(p);
  }
  p->cur_lw = p->lw; p->cur_lh = p->lh;
  p->output = out;
  p->surface = wl_compositor_create_surface(compositor);
  p->input = wl_compositor_create_region(compositor);
  wl_surface_set_input_region(p->surface, p->input);
  wl_surface_set_buffer_scale(p->surface, 2);
  p->layer = zwlr_layer_shell_v1_get_layer_surface(layer_shell, p->surface, out ? out->wl : NULL, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, p->ns);
  zwlr_layer_surface_v1_add_listener(p->layer, &layer_listener, p);
  zwlr_layer_surface_v1_set_anchor(p->layer, p->anchor ? p->anchor : (ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT));
  zwlr_layer_surface_v1_set_size(p->layer, p->lw, p->lh);
  zwlr_layer_surface_v1_set_exclusive_zone(p->layer, -1);
  zwlr_layer_surface_v1_set_keyboard_interactivity(p->layer, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
  zwlr_layer_surface_v1_set_margin(p->layer, p->margin_top, p->margin_right, p->margin_bottom, p->margin_left);
  wl_surface_commit(p->surface);
  wl_display_flush(display);
}

/* ---- Claude-style cursor sprite (CPU SDF) ---- */
static const float ARROW[4][2] = {{0.0f,0.0f},{19.0f,5.2f},{11.0f,9.6f},{8.0f,18.5f}};
static float sd_polygon(float px, float py, const float (*v)[2], int n) {
  float dx = px - v[0][0], dy = py - v[0][1], d = dx * dx + dy * dy, sign = 1.0f;
  for (int i = 0; i < n; i++) {
    int j = (i + n - 1) % n;
    float ex = v[j][0] - v[i][0], ey = v[j][1] - v[i][1];
    float wx = px - v[i][0], wy = py - v[i][1];
    float t = (wx * ex + wy * ey) / (ex * ex + ey * ey);
    if (t < 0) t = 0; if (t > 1) t = 1;
    float bx = wx - ex * t, by = wy - ey * t;
    float b2 = bx * bx + by * by;
    if (b2 < d) d = b2;
    int c0 = py >= v[i][1], c1 = py < v[j][1], c2 = ex * wy > ey * wx;
    if ((c0 && c1 && c2) || (!c0 && !c1 && !c2)) sign = -sign;
  }
  return sign * sqrtf(d);
}
static int clamp_i(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }
static float smoothstepf(float a, float b, float x) {
  float t = (x - a) / (b - a);
  if (t < 0) t = 0; if (t > 1) t = 1;
  return t * t * (3.0f - 2.0f * t);
}
static void over4(float dst[4], const float rgb[3], float a) {
  dst[0] = rgb[0] * a + dst[0] * (1 - a);
  dst[1] = rgb[1] * a + dst[1] * (1 - a);
  dst[2] = rgb[2] * a + dst[2] * (1 - a);
  dst[3] = a + dst[3] * (1 - a);
}
static void draw_cursor_sprite(uint8_t *out) {
  const float scale = 2.0f, half = CURSOR_SIZE / 2.0f;
  float fog_rgb[3] = { TINT_R + (1 - TINT_R) * 0.35f, TINT_G + (1 - TINT_G) * 0.35f, TINT_B + (1 - TINT_B) * 0.35f };
  float body_rgb[3] = { TINT_R * 0.62f, TINT_G * 0.62f, TINT_B * 0.62f };
  for (int y = 0; y < CURSOR_PX; y++) {
    for (int x = 0; x < CURSOR_PX; x++) {
      float p0 = (x + 0.5f) / scale - half;
      float p1 = (y + 0.5f) / scale - half;
      float fdx = p0 - 8.0f, fdy = p1 - 8.5f;
      float fd = sqrtf(fdx * fdx + fdy * fdy);
      float fog = (0.36f * expf(-(fd / 17.0f) * (fd / 17.0f)) + 0.09f * expf(-(fd / 30.0f) * (fd / 30.0f))) * (1.0f - smoothstepf(26.0f, 44.0f, fd));
      float c[4] = {0,0,0,0};
      over4(c, fog_rgb, fog);
      float sd_shadow = sd_polygon(p0, p1 - 1.4f, ARROW, 4) - 2.2f;
      float black[3] = {0,0,0};
      over4(c, black, 0.38f * (1.0f - smoothstepf(-1.0f, 4.5f, sd_shadow)));
      float d = sd_polygon(p0, p1, ARROW, 4) - 2.2f;
      float outer = 0.5f - d * scale; if (outer < 0) outer = 0; if (outer > 1) outer = 1;
      float inner = 0.5f - (d + 1.7f) * scale; if (inner < 0) inner = 0; if (inner > 1) inner = 1;
      float white[3] = {0.97f, 0.97f, 0.98f};
      over4(c, white, outer);
      over4(c, body_rgb, inner);
      int alpha = (int)lroundf(c[3] * 255.0f);
      int i = (y * CURSOR_PX + x) * 4;
      int ch[3];
      for (int k = 0; k < 3; k++) { ch[k] = (int)lroundf(c[k] * 255.0f); if (ch[k] > alpha) ch[k] = alpha; }
      out[i] = (uint8_t)ch[2]; out[i+1] = (uint8_t)ch[1]; out[i+2] = (uint8_t)ch[0]; out[i+3] = (uint8_t)alpha;
    }
  }
}

/* ---- status pill ---- */
static void rr_path(cairo_t *cr, double x, double y, double w, double h, double r) {
  if (r > w / 2) r = w / 2; if (r > h / 2) r = h / 2;
  cairo_new_sub_path(cr);
  cairo_arc(cr, x + w - r, y + r, r, -M_PI / 2, 0);
  cairo_arc(cr, x + w - r, y + h - r, r, 0, M_PI / 2);
  cairo_arc(cr, x + r, y + h - r, r, M_PI / 2, M_PI);
  cairo_arc(cr, x + r, y + r, r, M_PI, 3 * M_PI / 2);
  cairo_close_path(cr);
}
static void draw_pill(uint8_t *data) {
  cairo_surface_t *s = cairo_image_surface_create_for_data(data, CAIRO_FORMAT_ARGB32, PILL_PX_W, PILL_PX_H, PILL_PX_W * 4);
  cairo_t *cr = cairo_create(s);
  cairo_set_operator(cr, CAIRO_OPERATOR_CLEAR); cairo_paint(cr);
  cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
  cairo_scale(cr, 2.0, 2.0);
  cairo_font_options_t *fo = cairo_font_options_create();
  cairo_font_options_set_antialias(fo, CAIRO_ANTIALIAS_GRAY);
  cairo_set_font_options(cr, fo);
  cairo_font_options_destroy(fo);

  const char *title = "Muse is using your computer";
  const char *label = status_label;
  const double text_size = 14.0;
  cairo_text_extents_t te_t, te_l;
  cairo_font_extents_t fe;
  cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
  cairo_set_font_size(cr, text_size);
  cairo_text_extents(cr, title, &te_t);
  cairo_font_extents(cr, &fe);
  double ascent = fe.ascent, line = fe.ascent + fe.descent;
  cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
  cairo_set_font_size(cr, text_size);
  cairo_text_extents(cr, label, &te_l);
  double title_w = te_t.x_advance, label_w = te_l.x_advance;
  double pad_x = 18.0, pad_y = 9.0, dot = 8.0, gap = 10.0;
  double w = pad_x * 2 + dot + gap + title_w + gap + label_w;
  double h = pad_y * 2 + line;
  double x = ((PILL_W - w) / 2.0); if (x < 0) x = 0;
  double y = 6.0;
  for (int step = 1; step <= 4; step++) {
    double grow = step * 2.0;
    rr_path(cr, x - grow, y - grow + 4.0, w + 2 * grow, h + 2 * grow, h / 2 + grow);
    cairo_set_source_rgba(cr, 0, 0, 0, 0.35 / 6.0);
    cairo_fill(cr);
  }
  rr_path(cr, x, y, w, h, h / 2);
  cairo_set_source_rgba(cr, 0.09, 0.09, 0.11, 0.86);
  cairo_fill_preserve(cr);
  cairo_set_source_rgba(cr, 1, 1, 1, 0.12);
  cairo_set_line_width(cr, 1.0);
  cairo_stroke(cr);
  double cy = y + h / 2.0;
  double dcx = x + pad_x + dot / 2.0;
  cairo_arc(cr, dcx, cy, dot, 0, 2 * M_PI);
  cairo_set_source_rgba(cr, TINT_R, TINT_G, TINT_B, 0.25);
  cairo_fill(cr);
  cairo_arc(cr, dcx, cy, dot / 2.0, 0, 2 * M_PI);
  cairo_set_source_rgba(cr, TINT_R, TINT_G, TINT_B, 1.0);
  cairo_fill(cr);
  double baseline = y + pad_y + ascent;
  double tx = x + pad_x + dot + gap;
  cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
  cairo_set_font_size(cr, text_size);
  cairo_set_source_rgba(cr, 1, 1, 1, 0.95);
  cairo_move_to(cr, tx, baseline);
  cairo_show_text(cr, title);
  cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
  cairo_set_font_size(cr, text_size);
  cairo_set_source_rgba(cr, 1, 1, 1, 0.60);
  cairo_move_to(cr, tx + title_w + gap, baseline);
  cairo_show_text(cr, label);
  cairo_destroy(cr);
  cairo_surface_destroy(s);
}

/* ---- edge glow (top/bottom/left/right strips) ---- */
static double now_sec(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec + (double)ts.tv_nsec / 1000000000.0;
}
static void draw_edge_glow(uint8_t *data, int w, int h, int edge) {
  cairo_surface_t *s = cairo_image_surface_create_for_data(data, CAIRO_FORMAT_ARGB32, w, h, w * 4);
  cairo_t *cr = cairo_create(s);
  cairo_set_operator(cr, CAIRO_OPERATOR_CLEAR); cairo_paint(cr);
  cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
  double W = w, H = h;
  cairo_pattern_t *g = NULL;
  if (edge == 0) g = cairo_pattern_create_linear(0, 0, 0, H);
  else if (edge == 1) g = cairo_pattern_create_linear(0, H, 0, 0);
  else if (edge == 2) g = cairo_pattern_create_linear(0, 0, W, 0);
  else g = cairo_pattern_create_linear(W, 0, 0, 0);
  cairo_pattern_add_color_stop_rgba(g, 0.0, TINT_R, TINT_G, TINT_B, 0.55);
  cairo_pattern_add_color_stop_rgba(g, 0.35, TINT_R, TINT_G, TINT_B, 0.18);
  cairo_pattern_add_color_stop_rgba(g, 1.0, TINT_R, TINT_G, TINT_B, 0.0);
  cairo_set_source(cr, g);
  cairo_rectangle(cr, 0, 0, W, H);
  cairo_fill(cr);
  cairo_pattern_destroy(g);
  cairo_destroy(cr);
  cairo_surface_destroy(s);
}

/* ---- keyboard bubble (keycaps or typed text) ---- */
static double measure_text(cairo_t *cr, const char *family, cairo_font_weight_t weight, double size, const char *s) {
  cairo_select_font_face(cr, family, CAIRO_FONT_SLANT_NORMAL, weight);
  cairo_set_font_size(cr, size);
  cairo_text_extents_t te;
  cairo_text_extents(cr, s, &te);
  return te.x_advance;
}
static const char *pick_font(const char *s) {
  if (s) {
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
      if (*p >= 0x80) return "Noto Sans CJK SC";
    }
  }
  return "SF Pro Text";
}
static void bubble_frame(cairo_t *cr, double x, double y, double w, double h, double alpha) {
  for (int step = 1; step <= 4; step++) {
    double grow = step * 2.0;
    rr_path(cr, x - grow, y - grow + 4.0, w + 2 * grow, h + 2 * grow, 10.0 + grow);
    cairo_set_source_rgba(cr, 0, 0, 0, 0.35 * alpha / 6.0);
    cairo_fill(cr);
  }
  rr_path(cr, x, y, w, h, 10.0);
  cairo_set_source_rgba(cr, 0.09, 0.09, 0.11, 0.88 * alpha);
  cairo_fill_preserve(cr);
  cairo_set_source_rgba(cr, TINT_R, TINT_G, TINT_B, 0.55 * alpha);
  cairo_set_line_width(cr, 1.0);
  cairo_stroke(cr);
}
static void draw_bubble(uint8_t *data, double alpha, int blink) {
  if (alpha <= 0.0) return;
  cairo_surface_t *s = cairo_image_surface_create_for_data(data, CAIRO_FORMAT_ARGB32, BUBBLE_PX_W, BUBBLE_PX_H, BUBBLE_PX_W * 4);
  cairo_t *cr = cairo_create(s);
  cairo_set_operator(cr, CAIRO_OPERATOR_CLEAR); cairo_paint(cr);
  cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
  cairo_scale(cr, 2.0, 2.0);
  cairo_font_options_t *fo = cairo_font_options_create();
  cairo_font_options_set_antialias(fo, CAIRO_ANTIALIAS_GRAY);
  cairo_set_font_options(cr, fo);
  cairo_font_options_destroy(fo);
  cairo_font_extents_t fe;
  cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
  cairo_set_font_size(cr, 13.0);
  cairo_font_extents(cr, &fe);
  double ascent = fe.ascent, line = fe.ascent + fe.descent;
  double x = 8.0, y = 6.0, pad = 8.0;
  double h = line + 2.0 * pad;
  if (bubble_mode == 1) {
    double cap_pad = 9.0;
    double plus_w = measure_text(cr, "SF Pro Text", CAIRO_FONT_WEIGHT_NORMAL, 12.0, "+");
    double widths[4];
    double inner = 0.0;
    for (int i = 0; i < bubble_key_count; i++) {
      widths[i] = measure_text(cr, pick_font(bubble_keys[i]), CAIRO_FONT_WEIGHT_BOLD, 13.0, bubble_keys[i]) + 2.0 * cap_pad;
      inner += widths[i];
    }
    if (bubble_key_count > 1) inner += (bubble_key_count - 1) * (plus_w + 10.0);
    double w = inner + 2.0 * pad;
    bubble_frame(cr, x, y, w, h, alpha);
    double cx = x + pad;
    double cap_h = line + 4.0;
    double cap_y = y + (h - cap_h) / 2.0;
    for (int i = 0; i < bubble_key_count; i++) {
      if (i > 0) {
        cx += 5.0;
        cairo_select_font_face(cr, "SF Pro Text", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
        cairo_set_font_size(cr, 12.0);
        cairo_set_source_rgba(cr, 1, 1, 1, 0.5 * alpha);
        cairo_move_to(cr, cx, cap_y + 2.0 + ascent);
        cairo_show_text(cr, "+");
        cx += plus_w + 5.0;
      }
      rr_path(cr, cx, cap_y + 2.0, widths[i], cap_h, 6.0);
      cairo_set_source_rgba(cr, 0, 0, 0, 0.5 * alpha);
      cairo_fill(cr);
      rr_path(cr, cx, cap_y, widths[i], cap_h, 6.0);
      cairo_set_source_rgba(cr, 1, 1, 1, 0.10 * alpha);
      cairo_fill_preserve(cr);
      cairo_set_source_rgba(cr, 1, 1, 1, 0.30 * alpha);
      cairo_set_line_width(cr, 1.0);
      cairo_stroke(cr);
      cairo_select_font_face(cr, pick_font(bubble_keys[i]), CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
      cairo_set_font_size(cr, 13.0);
      cairo_set_source_rgba(cr, 1, 1, 1, 0.95 * alpha);
      cairo_move_to(cr, cx + cap_pad, cap_y + 2.0 + ascent);
      cairo_show_text(cr, bubble_keys[i]);
      cx += widths[i];
    }
  } else if (bubble_mode == 2 && bubble_text) {
    PangoLayout *layout = pango_cairo_create_layout(cr);
    PangoFontDescription *desc = pango_font_description_from_string("Noto Sans CJK SC");
    pango_font_description_set_absolute_size(desc, 13.0 * PANGO_SCALE);
    pango_layout_set_font_description(layout, desc);
    pango_layout_set_text(layout, bubble_text, -1);
    int pw = 0, ph = 0;
    pango_layout_get_pixel_size(layout, &pw, &ph);
    double w = pad + pw + 6.0 + pad;
    double bh = ph + 2.0 * pad;
    bubble_frame(cr, x, y, w, bh, alpha);
    double tx = x + pad;
    double ty = y + pad;
    cairo_set_source_rgba(cr, 1, 1, 1, 0.95 * alpha);
    cairo_move_to(cr, tx, ty);
    pango_cairo_show_layout(cr, layout);
    if (blink) {
      rr_path(cr, tx + pw + 4.0, ty, 2.0, ph, 1.0);
      cairo_set_source_rgba(cr, TINT_R, TINT_G, TINT_B, alpha);
      cairo_fill(cr);
    }
    pango_font_description_free(desc);
    g_object_unref(layout);
  }
  cairo_destroy(cr);
  cairo_surface_destroy(s);
}
static void hide_bubble(void) {
  panel_destroy(&bubble_panel);
  bubble_mode = 0;
  for (int i = 0; i < bubble_key_count; i++) { free(bubble_keys[i]); bubble_keys[i] = NULL; }
  bubble_key_count = 0;
  free(bubble_text); bubble_text = NULL;
  bubble_last_blink = -1; bubble_last_alpha = -1;
}
static void bubble_place(void) {
  bubble_panel.anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT;
  if (active_out && has_cursor_pos) {
    bubble_panel.margin_left = clamp_i((int)lround(last_lx + 18.0), 0, last_sw - BUBBLE_W);
    bubble_panel.margin_top = clamp_i((int)lround(last_ly + 22.0), 0, last_sh - BUBBLE_H);
  } else {
    bubble_panel.margin_left = (last_sw - BUBBLE_W) / 2;
    bubble_panel.margin_top = PILL_TOP + PILL_H;
  }
  bubble_panel.margin_right = 0; bubble_panel.margin_bottom = 0;
  if (active_out) {
    buffer_init(&bubble_panel.buf, BUBBLE_PX_W, BUBBLE_PX_H);
    panel_ensure(&bubble_panel, active_out);
    if (bubble_panel.layer) {
      zwlr_layer_surface_v1_set_margin(bubble_panel.layer, bubble_panel.margin_top, 0, 0, bubble_panel.margin_left);
      if (bubble_panel.surface) wl_surface_commit(bubble_panel.surface);
      wl_display_flush(display);
    }
  }
}
static void show_bubble_keys(char **keys, int count) {
  hide_bubble();
  if (count > 4) count = 4;
  for (int i = 0; i < count; i++) bubble_keys[i] = strdup(keys[i] ? keys[i] : "");
  bubble_key_count = count;
  bubble_mode = 1;
  bubble_started = now_sec();
  bubble_place();
}
static void show_bubble_text(const char *text) {
  hide_bubble();
  bubble_text = strdup(text ? text : "");
  bubble_mode = 2;
  bubble_started = now_sec();
  bubble_place();
}
static void tick_bubble(void) {
  if (!bubble_mode) return;
  double age = now_sec() - bubble_started;
  if (age > KEYS_SHOWN) { hide_bubble(); return; }
  double alpha = (age / 0.12 < 1.0 ? age / 0.12 : 1.0);
  double tail = (KEYS_SHOWN - age) / 0.3;
  if (tail < 0) tail = 0; if (tail > 1) tail = 1;
  alpha *= tail;
  int blink = ((int)floor(age * 2.5) % 2) == 0;
  if (bubble_panel.buf.data && bubble_panel.configured) {
    draw_bubble(bubble_panel.buf.data, alpha, blink);
    bubble_panel.dirty = 1;
    panel_commit(&bubble_panel);
  }
}
static int b64val(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}
static int b64decode(const char *src, unsigned char *out, int cap) {
  int len = 0, val = 0, valb = -8;
  for (const char *p = src; *p && *p != '\n' && *p != '\r'; p++) {
    int d = b64val(*p);
    if (d < 0) { if (*p == '=') break; continue; }
    val = (val << 6) + d; valb += 6;
    if (valb >= 0) {
      if (len >= cap - 1) break;
      out[len++] = (unsigned char)((val >> valb) & 0xFF);
      valb -= 8;
    }
  }
  out[len] = 0;
  return len;
}

/* ---- outputs / registry ---- */
static void output_geometry(void *d, struct wl_output *w, int32_t x, int32_t y, int32_t pw, int32_t ph, int32_t sub, const char *mk, const char *md, int32_t tr) { (void)d;(void)w;(void)x;(void)y;(void)pw;(void)ph;(void)sub;(void)mk;(void)md;(void)tr; }
static void output_mode(void *d, struct wl_output *w, uint32_t f, int32_t wd, int32_t ht, int32_t r) { (void)d;(void)w;(void)f;(void)wd;(void)ht;(void)r; }
static void output_done(void *d, struct wl_output *w) { (void)d;(void)w; }
static void output_scale(void *d, struct wl_output *w, int32_t factor) { (void)w; ((struct Output *)d)->scale = factor; }
static void output_name(void *d, struct wl_output *w, const char *name) { (void)w; struct Output *o = d; free(o->name); o->name = strdup(name); }
static void output_desc(void *d, struct wl_output *w, const char *desc) { (void)d;(void)w;(void)desc; }
static const struct wl_output_listener output_listener = { output_geometry, output_mode, output_done, output_scale, output_name, output_desc };

static void registry_global(void *d, struct wl_registry *reg, uint32_t name, const char *iface, uint32_t version) {
  (void)d;
  if (!strcmp(iface, wl_compositor_interface.name)) compositor = wl_registry_bind(reg, name, &wl_compositor_interface, version < 4 ? version : 4);
  else if (!strcmp(iface, wl_shm_interface.name)) shm = wl_registry_bind(reg, name, &wl_shm_interface, 1);
  else if (!strcmp(iface, zwlr_layer_shell_v1_interface.name)) layer_shell = wl_registry_bind(reg, name, &zwlr_layer_shell_v1_interface, version < 4 ? version : 4);
  else if (!strcmp(iface, wl_output_interface.name)) {
    struct Output *o = calloc(1, sizeof(*o)); o->scale = 1;
    o->wl = wl_registry_bind(reg, name, &wl_output_interface, version < 4 ? version : 4);
    wl_output_add_listener(o->wl, &output_listener, o);
    o->next = outputs; outputs = o;
  }
}
static void registry_remove(void *d, struct wl_registry *r, uint32_t n) { (void)d;(void)r;(void)n; }
static const struct wl_registry_listener registry_listener = { registry_global, registry_remove };

static struct Output *find_output(const char *name) {
  for (struct Output *o = outputs; o; o = o->next) if (o->name && !strcmp(o->name, name)) return o;
  return NULL;
}
static void hide_overlay(void) {
  panel_destroy(&cursor_panel);
  panel_destroy(&pill_panel);
  hide_bubble();
  for (int i = 0; i < 4; i++) panel_destroy(&edge_panels[i]);
  active_out = NULL;
  has_cursor_pos = 0;
  cursor_visible = 0;
  wl_display_flush(display);
}

static void update_overlay(const char *mon, double lx, double ly, int sw, int sh) {
  struct Output *out = find_output(mon);
  if (sw < 120) sw = 120; if (sh < 120) sh = 120;
  active_out = out;
  last_lx = lx; last_ly = ly; last_sw = sw; last_sh = sh; has_cursor_pos = 1;
  cursor_panel.margin_left = clamp_i((int)lround(lx - CURSOR_SIZE / 2.0), 0, sw - CURSOR_SIZE);
  cursor_panel.margin_top = clamp_i((int)lround(ly - CURSOR_SIZE / 2.0), 0, sh - CURSOR_SIZE);
  pill_panel.margin_left = (sw - PILL_W) / 2;
  pill_panel.margin_top = PILL_TOP;
  panel_ensure(&cursor_panel, out);
  panel_ensure(&pill_panel, out);
  if (cursor_panel.layer) zwlr_layer_surface_v1_set_margin(cursor_panel.layer, cursor_panel.margin_top, 0, 0, cursor_panel.margin_left);
  if (pill_panel.layer) zwlr_layer_surface_v1_set_margin(pill_panel.layer, pill_panel.margin_top, 0, 0, pill_panel.margin_left);
  buffer_init(&cursor_panel.buf, CURSOR_PX, CURSOR_PX);
  if (!cursor_drawn) { draw_cursor_sprite(cursor_panel.buf.data); cursor_drawn = 1; cursor_panel.dirty = 1; }
  buffer_init(&pill_panel.buf, PILL_PX_W, PILL_PX_H);
  if (pill_panel.buf.data && !pill_panel.attached) { draw_pill(pill_panel.buf.data); pill_panel.dirty = 1; }
  cursor_visible = 1;
  panel_commit(&cursor_panel);
  panel_commit(&pill_panel);
  for (int i = 0; i < 4; i++) {
    struct Panel *e = &edge_panels[i];
    int ew, eh;
    uint32_t anchor;
    if (i == 0) { ew = sw; eh = EDGE; anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT; e->ns = edge_names[i]; }
    else if (i == 1) { ew = sw; eh = EDGE; anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM | ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT; e->ns = edge_names[i]; }
    else if (i == 2) { ew = EDGE; eh = sh; anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP; e->ns = edge_names[i]; }
    else { ew = EDGE; eh = sh; anchor = ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT | ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP; e->ns = edge_names[i]; }
    int fresh = !(e->surface && e->output == out && e->cur_lw == ew && e->cur_lh == eh);
    if (!fresh) continue;
    e->lw = ew; e->lh = eh; e->anchor = anchor;
    e->margin_left = e->margin_top = e->margin_right = e->margin_bottom = 0;
    buffer_init(&e->buf, ew * 2, eh * 2);
    draw_edge_glow(e->buf.data, ew * 2, eh * 2, i);
    e->dirty = 1;
    panel_ensure(e, out);
  }
  if (bubble_mode) bubble_place();
}

int main(void) {
  display = wl_display_connect(NULL);
  if (!display) { fprintf(stderr, "wayland connect failed\n"); return 1; }
  registry = wl_display_get_registry(display);
  wl_registry_add_listener(registry, &registry_listener, NULL);
  wl_display_roundtrip(display);
  wl_display_roundtrip(display);
  if (!compositor || !shm || !layer_shell) { fprintf(stderr, "missing wayland protocols\n"); return 1; }

  char inbuf[4096]; size_t used = 0;
  while (running) {
    while (wl_display_prepare_read(display) != 0) wl_display_dispatch_pending(display);
    wl_display_flush(display);
    struct pollfd fds[2] = {{ wl_display_get_fd(display), POLLIN, 0 }, { STDIN_FILENO, POLLIN, 0 }};
    int r = poll(fds, 2, bubble_mode ? 16 : 500);
    if (r < 0 && errno != EINTR) break;
    if (fds[0].revents & POLLIN) {
      if (wl_display_read_events(display) < 0) break;
      wl_display_dispatch_pending(display);
    } else wl_display_cancel_read(display);
    if (fds[1].revents & (POLLIN | POLLHUP)) {
      ssize_t n = read(STDIN_FILENO, inbuf + used, sizeof(inbuf) - used - 1);
      if (n <= 0) break;
      used += (size_t)n; inbuf[used] = 0;
      char *start = inbuf, *nl;
      while ((nl = strchr(start, '\n')) != NULL) {
        *nl = 0;
        if (!strcmp(start, "hide")) hide_overlay();
        else if (!strcmp(start, "quit")) running = 0;
        else if (!strncmp(start, "status ", 7)) {
          snprintf(status_label, sizeof(status_label), "%s", start + 7);
          if (pill_panel.buf.data) { draw_pill(pill_panel.buf.data); pill_panel.dirty = 1; panel_commit(&pill_panel); }
        } else if (!strncmp(start, "cursor ", 7)) {
          char mon[64]; double lx = 0, ly = 0; int sw = 0, sh = 0;
          if (sscanf(start + 7, "%63s %lf %lf %d %d", mon, &lx, &ly, &sw, &sh) == 5) update_overlay(mon, lx, ly, sw, sh);
        } else if (!strncmp(start, "keys ", 5)) {
          unsigned char kb[1024];
          int len = b64decode(start + 5, kb, sizeof(kb));
          if (len > 0) {
            char *parts[4]; int count = 0;
            char *cur = (char *)kb;
            for (int i = 0; i < len && count < 4; i++) {
              if (kb[i] == 0x1f) { kb[i] = 0; parts[count++] = cur; cur = (char *)kb + i + 1; }
            }
            if (count < 4 && cur < (char *)kb + len) parts[count++] = cur;
            if (count > 0) show_bubble_keys(parts, count);
          }
        } else if (!strncmp(start, "text ", 5)) {
          unsigned char tb[2048];
          int len = b64decode(start + 5, tb, sizeof(tb));
          if (len > 0) show_bubble_text((char *)tb);
        }
        start = nl + 1;
      }
      used = (size_t)(inbuf + used - start);
      memmove(inbuf, start, used);
    }
    tick_bubble();
  }
  hide_overlay();
  if (wl_display_roundtrip(display) < 0) {}
  panel_destroy(&cursor_panel);
  panel_destroy(&pill_panel);
  panel_destroy(&bubble_panel);
  for (int i = 0; i < 4; i++) panel_destroy(&edge_panels[i]);
  wl_display_disconnect(display);
  return 0;
}
