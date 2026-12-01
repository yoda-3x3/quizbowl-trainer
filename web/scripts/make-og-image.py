"""
Generates public/og-image.png, the 1200x630 link-preview image used by the
Open Graph and Twitter tags in index.html and the static SEO pages.

Run from web/:

    python scripts/make-og-image.py

Needs Pillow (tested with 12). Colors mirror the classic dark palette in
src/theme.css. Fonts: the first font found from each list below is used, so the
script runs on Windows, macOS and Linux; if none is found it falls back to
Pillow's built-in font, which is plainer but still legible. The image carries
no domain name, so moving the site to a new origin does not require
regenerating it.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

WEB = Path(__file__).resolve().parent.parent
ICON = WEB / "public" / "icons" / "icon-512.png"
OUT = WEB / "public" / "og-image.png"

W, H = 1200, 630

# src/theme.css, classic dark palette.
BG = (11, 10, 8)  # --bg
PANEL = (28, 24, 19)  # --panel
LINE = (60, 52, 38)  # --line
INK = (243, 237, 224)  # --ink
INK_SOFT = (185, 171, 140)  # --ink-soft
ACCENT = (242, 153, 74)  # --accent

TITLE = "Quizbowl Trainer"
TAGLINE = "Free quizbowl & OAC practice \u2014 tossups, bonuses, live buzzer rooms, ranked play"

# The app's UI stack is Futura / Century Gothic / Questrial; its reading face is
# Lora / Georgia. Try those first, then common sans and serif fallbacks.
FONT_DIRS = [
    Path("C:/Windows/Fonts"),
    Path.home() / "AppData/Local/Microsoft/Windows/Fonts",
    Path("/Library/Fonts"),
    Path("/System/Library/Fonts"),
    Path("/System/Library/Fonts/Supplemental"),
    Path.home() / "Library/Fonts",
    Path("/usr/share/fonts"),
    Path("/usr/local/share/fonts"),
    Path.home() / ".fonts",
    Path.home() / ".local/share/fonts",
]

TITLE_FONTS = [
    "Futura.ttc",
    "GOTHICB.TTF",
    "Questrial-Regular.ttf",
    "segoeuib.ttf",
    "DejaVuSans-Bold.ttf",
    "LiberationSans-Bold.ttf",
    "Arial Bold.ttf",
    "arialbd.ttf",
]

TAGLINE_FONTS = [
    "Lora-Regular.ttf",
    "Lora[wght].ttf",
    "georgia.ttf",
    "Georgia.ttf",
    "DejaVuSerif.ttf",
    "LiberationSerif-Regular.ttf",
    "Times New Roman.ttf",
    "times.ttf",
]


def find_font(names: list[str]) -> Path | None:
    for name in names:
        for folder in FONT_DIRS:
            if not folder.is_dir():
                continue
            direct = folder / name
            if direct.is_file():
                return direct
            # Linux keeps fonts in nested family folders.
            for hit in folder.rglob(name):
                return hit
    return None


def load_font(names: list[str], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    path = find_font(names)
    if path is not None:
        try:
            return ImageFont.truetype(str(path), size)
        except OSError:
            pass
    print(f"warning: none of {names[:3]}... found, using Pillow's built-in font")
    return ImageFont.load_default(size=size)


def wrap(draw: ImageDraw.ImageDraw, text: str, font, max_width: int) -> list[str]:
    lines: list[str] = []
    current = ""
    for word in text.split():
        trial = f"{current} {word}".strip()
        if draw.textlength(trial, font=font) <= max_width or not current:
            current = trial
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def fit_title(draw: ImageDraw.ImageDraw, max_width: int):
    size = 92
    while size > 40:
        font = load_font(TITLE_FONTS, size)
        if draw.textlength(TITLE, font=font) <= max_width:
            return font
        size -= 4
    return load_font(TITLE_FONTS, size)


def warm_glow() -> Image.Image:
    """A soft accent glow behind the icon, so the background is not flat."""
    glow = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(glow)
    d.ellipse((-160, 40, 620, 620), fill=(54, 34, 16))
    return glow.filter(ImageFilter.GaussianBlur(120))


def icon_tile(size: int, radius: int) -> Image.Image:
    """The app icon on a rounded tile, like a home-screen launcher."""
    icon = Image.open(ICON).convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    tile = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    tile.paste(icon, (0, 0), mask)
    return tile


def main() -> None:
    img = warm_glow().convert("RGBA")
    draw = ImageDraw.Draw(img)

    # Icon, left, vertically centred, with a thin warm border.
    tile_size = 300
    tile_x, tile_y = 96, (H - tile_size) // 2
    border = 3
    draw.rounded_rectangle(
        (tile_x - border, tile_y - border, tile_x + tile_size + border - 1, tile_y + tile_size + border - 1),
        radius=66 + border,
        fill=LINE,
    )
    img.alpha_composite(icon_tile(tile_size, 66), (tile_x, tile_y))

    # Text column, right of the icon.
    text_x = tile_x + tile_size + 72
    text_w = W - text_x - 80

    title_font = fit_title(draw, text_w)
    tag_font = load_font(TAGLINE_FONTS, 38)
    tag_lines = wrap(draw, TAGLINE, tag_font, text_w)

    title_box = draw.textbbox((0, 0), TITLE, font=title_font)
    title_h = title_box[3] - title_box[1]
    line_h = int(tag_font.size * 1.38) if hasattr(tag_font, "size") else 50
    bar_h, gap_bar, gap_title = 6, 34, 34
    block_h = bar_h + gap_bar + title_h + gap_title + line_h * len(tag_lines)
    y = (H - block_h) // 2

    # Accent bar, title, tagline.
    draw.rounded_rectangle((text_x, y, text_x + 84, y + bar_h), radius=3, fill=ACCENT)
    y += bar_h + gap_bar
    draw.text((text_x, y - title_box[1]), TITLE, font=title_font, fill=INK)
    y += title_h + gap_title
    for line in tag_lines:
        draw.text((text_x, y), line, font=tag_font, fill=INK_SOFT)
        y += line_h

    # A quiet frame line along the bottom edge.
    draw.rectangle((0, H - 8, W, H), fill=PANEL)
    draw.rectangle((0, H - 8, 220, H), fill=ACCENT)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(OUT, "PNG", optimize=True)
    print(f"wrote {OUT.relative_to(WEB)} ({W}x{H})")


if __name__ == "__main__":
    main()
