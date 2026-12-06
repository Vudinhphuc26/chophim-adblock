from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "icons"
ICONS_DIR.mkdir(parents=True, exist_ok=True)


def draw_icon(size: int) -> Image.Image:
    # Render at 4x for crisp antialiasing then downsample
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = max(2, s // 16)
    radius = s // 4
    # Dark charcoal rounded background (Chợ Phim palette)
    draw.rounded_rectangle(
        [pad, pad, s - pad, s - pad],
        radius=radius,
        fill=(15, 17, 26, 255),
        outline=(245, 196, 81, 255),
        width=max(2, s // 24),
    )

    # Shield body inside (warm gold)
    cx, cy = s / 2, s / 2
    sw = s * 0.46
    sh = s * 0.52
    shield_pts = [
        (cx, cy - sh * 0.52),
        (cx + sw * 0.52, cy - sh * 0.28),
        (cx + sw * 0.44, cy + sh * 0.16),
        (cx, cy + sh * 0.54),
        (cx - sw * 0.44, cy + sh * 0.16),
        (cx - sw * 0.52, cy - sh * 0.28),
    ]
    draw.polygon(shield_pts, fill=(245, 196, 81, 255))

    # Play triangle cutout (dark charcoal)
    pw = s * 0.16
    ph = s * 0.20
    play_pts = [
        (cx - pw * 0.45, cy - ph * 0.55),
        (cx + pw * 0.72, cy),
        (cx - pw * 0.45, cy + ph * 0.55),
    ]
    draw.polygon(play_pts, fill=(15, 17, 26, 255))

    # Subtle diagonal block slash accent across corner
    slash_w = max(2, s // 14)
    draw.line(
        [(cx - sw * 0.52, cy + sh * 0.42), (cx + sw * 0.52, cy - sh * 0.42)],
        fill=(255, 251, 235, 240),
        width=slash_w,
    )

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    for size in (16, 48, 128):
        out = ICONS_DIR / f"icon-{size}.png"
        draw_icon(size).save(out, format="PNG")
        print(f"Generated {out} ({size}x{size})")


if __name__ == "__main__":
    main()
