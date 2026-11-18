#!/usr/bin/env python3
"""Build the OpenBot X native launcher assets from the AI-generated icon.

Input : /tmp/g_C.jpg  (Leonardo @cf/leonardo/lucid-origin, 1120x1120)
Output: apps/mobile/assets/icons/
          app-icon.png                 1024x1024 RGBA  (main icon, full bleed)
          android-adaptive-eyes.png    1024x1024 RGBA  (foreground, X only)
          android-adaptive-background.png 1024x1024  (navy background)
          notification-icon.png        96x96 RGBA      (white X silhouette)
        apps/mobile/assets/splash/eyes.png  960x960  (X mark on navy)

The mark is separated from the background by RGB euclidean distance, not by
luminance: the X is a saturated blue/violet whose luminance sits close to the
navy background, so a luminance threshold flattens it to ~30% alpha.
"""
import os
from PIL import Image, ImageDraw, ImageFilter

SRC = "/tmp/g_C.jpg"
ICON_DIR = "/workspaces/openbot-fork/apps/mobile/assets/icons"
SPLASH_DIR = "/workspaces/openbot-fork/apps/mobile/assets/splash"

BG_EDGE = (4, 13, 41)      # #040D29 measured from the generated art
BG_CORE = (22, 32, 79)     # #16204F radial core


def extract_mark():
    """Pull the X out of the generated square as RGBA with alpha."""
    im = Image.open(SRC).convert("RGB")
    W, H = im.size
    corners = [
        im.crop((0, 0, 80, 80)),
        im.crop((W - 80, 0, W, 80)),
        im.crop((0, H - 80, 80, H)),
        im.crop((W - 80, H - 80, W, H)),
    ]
    px_bg = [0.0, 0.0, 0.0]
    for c in corners:
        st = c.resize((1, 1)).getpixel((0, 0))
        for i in range(3):
            px_bg[i] += st[i] / len(corners)
    px_bg = tuple(px_bg)

    ref = sum((255.0 - px_bg[i]) ** 2 for i in range(3)) ** 0.5

    src_px = im.load()
    fg = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out_px = fg.load()
    for y in range(H):
        for x in range(W):
            p = src_px[x, y]
            d = sum((p[i] - px_bg[i]) ** 2 for i in range(3)) ** 0.5
            a = min(1.0, d / ref) ** 0.85
            if a <= 0.02:
                out_px[x, y] = (0, 0, 0, 0)
                continue
            c = [
                max(0, min(255, int(round((p[i] - (1 - a) * px_bg[i]) / a))))
                for i in range(3)
            ]
            out_px[x, y] = (c[0], c[1], c[2], int(a * 255))
    return fg, px_bg


def radial_bg(size):
    """Deep navy radial gradient background."""
    base = Image.new("RGB", (size, size), BG_EDGE)
    glow = Image.new("L", (size, size), 0)
    ImageDraw.Draw(glow).ellipse(
        [size * 0.10, size * 0.10, size * 0.90, size * 0.90], fill=255
    )
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.17))
    return Image.composite(Image.new("RGB", (size, size), BG_CORE), base, glow)


def fit_mark(fg, canvas, ratio=0.60):
    """Crop the mark to its bbox and centre it on a transparent canvas.

    The bbox is computed from a solid-alpha threshold, not the full alpha
    range: the generated art carries a wide soft glow, and the raw bbox
    counts that glow, which shrinks the visible mark to ~20% of the canvas.
    """
    out = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    alpha = fg.split()[3]
    bb = alpha.point(lambda v: 255 if v > 40 else 0).getbbox()
    if bb is None:
        bb = alpha.getbbox()
    mark = fg.crop(bb)
    target = int(canvas * ratio)
    k = target / max(mark.size)
    mark = mark.resize(
        (max(1, int(mark.size[0] * k)), max(1, int(mark.size[1] * k))),
        Image.LANCZOS,
    )
    out.alpha_composite(mark, ((canvas - mark.size[0]) // 2, (canvas - mark.size[1]) // 2))
    return out


def silhouette(fg, canvas, ratio=0.60):
    """Solid white version of the mark."""
    alpha = fg.split()[3]
    bb = alpha.point(lambda v: 255 if v > 40 else 0).getbbox()
    if bb is None:
        bb = alpha.getbbox()
    mark = alpha.crop(bb)
    target = int(canvas * ratio)
    k = target / max(mark.size)
    mark = mark.resize(
        (max(1, int(mark.size[0] * k)), max(1, int(mark.size[1] * k))),
        Image.LANCZOS,
    )
    out = Image.new("L", (canvas, canvas), 0)
    out.paste(mark, ((canvas - mark.size[0]) // 2, (canvas - mark.size[1]) // 2))
    return out.convert("RGBA")


def main():
    os.makedirs(ICON_DIR, exist_ok=True)
    os.makedirs(SPLASH_DIR, exist_ok=True)
    fg, bg_px = extract_mark()
    print("bg measured:", [round(v, 1) for v in bg_px])

    # Main icon: full bleed background + mark
    main_icon = radial_bg(1024).convert("RGBA")
    main_icon.alpha_composite(fit_mark(fg, 1024, 0.56))
    main_icon.save(os.path.join(ICON_DIR, "app-icon.png"))
    print("app-icon.png 1024 ok")

    # Adaptive foreground: the mark only, inside the 66/108 safe zone
    fit_mark(fg, 1024, 0.44).save(os.path.join(ICON_DIR, "android-adaptive-eyes.png"))
    print("android-adaptive-eyes.png ok")

    # Adaptive background
    radial_bg(1024).save(os.path.join(ICON_DIR, "android-adaptive-background.png"))
    print("android-adaptive-background.png ok")

    # Notification icon: white glyph, the platform tints it
    silhouette(fg, 96, 0.82).save(os.path.join(ICON_DIR, "notification-icon.png"))
    print("notification-icon.png 96 ok")

    # Splash
    splash = radial_bg(960).convert("RGBA")
    splash.alpha_composite(fit_mark(fg, 960, 0.52))
    splash.save(os.path.join(SPLASH_DIR, "eyes.png"))
    print("splash/eyes.png 960 ok")


if __name__ == "__main__":
    main()
