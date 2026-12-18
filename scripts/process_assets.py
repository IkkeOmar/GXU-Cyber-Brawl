#!/usr/bin/env python3
"""Asset processing & procedural comic-ink generation pipeline for Cyber-Brawl Arena.

1. Extracts and frames 256x256 class portraits and 320x180 cavern preview from
   high-resolution concept art in docs/concept-art/.
2. Chroma-keys and despills Nano Banana sprite/tile sheets into transparent PNGs
   with zero color halos and consistent 128x128 / 96x96 dimensions.
3. Generates 96x96 dark cyberpunk comic-ink tile sets and 320x180 map previews
   for Plasma Foundry (foundry_*) and Cryo-Nexus (nexus_*).
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT_DIR = Path(__file__).resolve().parent.parent
CONCEPT_DIR = ROOT_DIR / "docs" / "concept-art"
ASSETS_DIR = ROOT_DIR / "public" / "assets"

INK = (10, 12, 17, 255)

# Portrait bounding boxes (left, top, right, bottom) on 2752x1536 concept sheets.
SHEET1_PORTRAITS: dict[str, tuple[int, int, int, int]] = {
    "brawler": (170, 58, 542, 430),
    "mech": (950, 25, 1510, 585),
    "medic": (2145, 65, 2575, 495),
    "assassin": (155, 815, 555, 1215),
    "hunter": (945, 795, 1445, 1295),
    "hazard": (1855, 885, 2195, 1225),
}

SHEET2_PORTRAITS: dict[str, tuple[int, int, int, int]] = {
    "jester": (105, 145, 515, 555),
    "glitcher": (1495, 130, 1935, 570),
}

CLASS_COLORS: dict[str, tuple[int, int, int]] = {
    "brawler": (255, 122, 24),
    "mech": (250, 204, 21),
    "medic": (34, 197, 94),
    "assassin": (192, 132, 252),
    "hunter": (34, 211, 238),
    "hazard": (255, 77, 46),
    "jester": (236, 72, 153),
    "glitcher": (56, 189, 248),
}


def resolve_concept_path(filename: str) -> Path:
    """Resolve concept art path from docs/concept-art/ or project root."""
    candidate = CONCEPT_DIR / filename
    if candidate.exists():
        return candidate
    fallback = ROOT_DIR / filename
    if fallback.exists():
        return fallback
    raise FileNotFoundError(f"Concept art file not found: {filename}")


def chroma_key_rgba(
    img: Image.Image,
    key: str = "green",
    strict_thresh: float = 95.0,
    soft_thresh: float = 24.0,
    min_component_px: int = 16,
) -> Image.Image:
    """Chroma-key solid #00FF00 or #FF00FF backgrounds with flood-fill + edge despill."""
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    if key == "green":
        chroma_excess = g - np.maximum(r, b)
        bright_enough = g > 135.0
        key_color = np.array([0.0, 255.0, 0.0], dtype=np.float32)
        pure_pocket = (chroma_excess > 115.0) & (r < 85.0) & (b < 85.0)
    elif key == "magenta":
        chroma_excess = np.minimum(r, b) - g
        bright_enough = (r > 135.0) & (b > 135.0)
        key_color = np.array([255.0, 0.0, 255.0], dtype=np.float32)
        pure_pocket = (chroma_excess > 115.0) & (g < 85.0)
    else:
        raise ValueError(f"Unsupported chroma key: {key}")

    candidate_bg = (chroma_excess > strict_thresh) & bright_enough

    seed_mask = np.zeros((h, w), dtype=bool)
    seed_mask[0, :] = candidate_bg[0, :]
    seed_mask[-1, :] = candidate_bg[-1, :]
    seed_mask[:, 0] = candidate_bg[:, 0]
    seed_mask[:, -1] = candidate_bg[:, -1]

    walkable = candidate_bg | pure_pocket
    bg_mask = ndimage.binary_propagation(seed_mask | pure_pocket, mask=walkable)

    near_bg = ndimage.binary_dilation(bg_mask, iterations=2)
    alpha = np.ones((h, w), dtype=np.float32)
    alpha[bg_mask] = 0.0

    fringe = near_bg & ~bg_mask
    fringe_mask = fringe & (chroma_excess > soft_thresh)
    denom = max(strict_thresh - soft_thresh, 1.0)
    fringe_alpha = np.clip(1.0 - (chroma_excess - soft_thresh) / denom, 0.0, 1.0)
    alpha[fringe_mask] = fringe_alpha[fringe_mask]

    fg_bin = alpha > 0.05
    labeled, num_features = ndimage.label(fg_bin)
    if num_features > 1:
        counts = np.bincount(labeled.ravel())
        keep = counts >= min_component_px
        keep[0] = False
        alpha[~keep[labeled]] = 0.0

    out_rgb = rgb.copy()
    edge_band = ndimage.binary_dilation(alpha < 0.05, iterations=2) & (alpha > 0.0)

    semi = edge_band & (alpha < 0.96) & (alpha > 0.04)
    if np.any(semi):
        a_s = alpha[semi][:, None]
        p_s = out_rgb[semi]
        unmixed = (p_s - (1.0 - a_s) * key_color[None, :]) / np.maximum(a_s, 0.12)
        out_rgb[semi] = np.clip(unmixed, 0.0, 255.0)

    if key == "green":
        er, eg, eb = out_rgb[:, :, 0], out_rgb[:, :, 1], out_rgb[:, :, 2]
        cap = np.maximum(er, eb) * 1.02
        despill = edge_band & (eg > cap)
        out_rgb[:, :, 1][despill] = cap[despill]
        warm_edge = edge_band & (er > 120.0) & (eb < 60.0) & (eg > er * 0.72)
        out_rgb[:, :, 1][warm_edge] = er[warm_edge] * 0.68
        ink_edge = edge_band & (np.maximum(er, eb) < 55.0) & (alpha < 0.85)
        out_rgb[:, :, :3][ink_edge] *= 0.65
    else:
        er, eg, eb = out_rgb[:, :, 0], out_rgb[:, :, 1], out_rgb[:, :, 2]
        cap = eg * 1.1 + 18.0
        despill = edge_band & (np.minimum(er, eb) > cap)
        out_rgb[:, :, 0][despill] = np.minimum(er[despill], cap[despill])
        out_rgb[:, :, 2][despill] = np.minimum(eb[despill], cap[despill])
        ink_edge = edge_band & (eg < 48.0) & (alpha < 0.85)
        out_rgb[:, :, :3][ink_edge] *= 0.6

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def trim_and_pad(
    img: Image.Image,
    target_size: tuple[int, int],
    padding_ratio: float = 0.06,
    bottom_align: bool = False,
) -> Image.Image:
    """Trim transparent margin, scale proportionally, and center/bottom-pad to target_size."""
    bbox = img.getbbox()
    if bbox is None:
        return Image.new("RGBA", target_size, (0, 0, 0, 0))

    cropped = img.crop(bbox)
    tw, th = target_size
    pad_w = int(round(tw * padding_ratio))
    pad_h = int(round(th * padding_ratio))
    avail_w = max(tw - 2 * pad_w, 1)
    avail_h = max(th - 2 * pad_h, 1)

    cw, ch = cropped.size
    scale = min(avail_w / cw, avail_h / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))

    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", target_size, (0, 0, 0, 0))
    ox = (tw - nw) // 2
    oy = (th - pad_h - nh) if bottom_align else (th - nh) // 2
    canvas.paste(resized, (ox, oy), resized)
    return canvas


def slice_grid(img: Image.Image, cols: int, rows: int, inset: int = 4) -> list[Image.Image]:
    """Slice an image into cols x rows cells (row-major)."""
    w, h = img.size
    cw = w / cols
    ch = h / rows
    cells: list[Image.Image] = []
    for r in range(rows):
        for c in range(cols):
            x0 = int(round(c * cw)) + inset
            y0 = int(round(r * ch)) + inset
            x1 = int(round((c + 1) * cw)) - inset
            y1 = int(round((r + 1) * ch)) - inset
            cells.append(img.crop((x0, y0, x1, y1)))
    return cells


def extract_floor_tile(
    cell: Image.Image,
    key: str,
    target_size: tuple[int, int] = (96, 96),
    crop_box_frac: tuple[float, float, float, float] = (0.10, 0.10, 0.90, 0.90),
    seamless_blend_px: int = 12,
    blend_floor: float = 0.0,
) -> Image.Image:
    """Extract interior floor texture inside borders and blend edges for seamless tiling."""
    rgba = chroma_key_rgba(cell, key=key)
    bbox = rgba.getbbox()
    if bbox is None:
        return Image.new("RGBA", target_size, (26, 30, 38, 255))

    cropped = rgba.crop(bbox)
    cw, ch = cropped.size
    lf, tf, rf, bf = crop_box_frac
    interior = cropped.crop(
        (int(round(cw * lf)), int(round(ch * tf)), int(round(cw * rf)), int(round(ch * bf)))
    ).convert("RGB")
    tile = interior.resize(target_size, Image.Resampling.LANCZOS)

    if seamless_blend_px > 0:
        arr = np.asarray(tile, dtype=np.float32)
        th, tw, _ = arr.shape
        shifted = np.roll(np.roll(arr, th // 2, axis=0), tw // 2, axis=1)
        yy, xx = np.mgrid[0:th, 0:tw]
        dx = np.minimum(xx, tw - 1 - xx)
        dy = np.minimum(yy, th - 1 - yy)
        dist = np.minimum(dx, dy).astype(np.float32)
        w_orig = np.clip(dist / float(seamless_blend_px), 0.0, 1.0)
        w_orig = blend_floor + (1.0 - blend_floor) * w_orig
        blended = w_orig[:, :, None] * arr + (1.0 - w_orig[:, :, None]) * shifted
        tile = Image.fromarray(np.clip(np.round(blended), 0, 255).astype(np.uint8), mode="RGB")

    return tile.convert("RGBA")


def build_portrait(
    source_img: Image.Image,
    box: tuple[int, int, int, int],
    accent_rgb: tuple[int, int, int],
    size: int = 256,
) -> Image.Image:
    """Crop a character portrait, apply dark cyber vignette & crisp frame."""
    crop = source_img.crop(box).convert("RGBA")
    crop = crop.resize((size, size), Image.Resampling.LANCZOS)

    arr = np.asarray(crop, dtype=np.float32)
    yy, xx = np.mgrid[0:size, 0:size]
    cx, cy = size / 2.0, size * 0.45
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / (size * 0.72)
    vig = np.clip(1.0 - 0.42 * np.maximum(dist - 0.55, 0.0), 0.52, 1.0)
    arr[:, :, :3] *= vig[:, :, None]
    framed = Image.fromarray(np.clip(np.round(arr), 0, 255).astype(np.uint8), mode="RGBA")

    draw = ImageDraw.Draw(framed)
    r, g, b = accent_rgb
    draw.rectangle((3, 3, size - 4, size - 4), outline=(r, g, b, 175), width=2)
    draw.rectangle((0, 0, size - 1, size - 1), outline=(9, 11, 16, 255), width=3)
    return framed


def extract_portraits_and_cavern_preview() -> None:
    """Generate the 8 256x256 class portraits and 320x180 cavern_preview.png."""
    portraits_dir = ASSETS_DIR / "portraits"
    maps_dir = ASSETS_DIR / "maps"
    portraits_dir.mkdir(parents=True, exist_ok=True)
    maps_dir.mkdir(parents=True, exist_ok=True)

    sheet1 = Image.open(resolve_concept_path("Gemini_Generated_Image_1vcs9b1vcs9b1vcs.jfif"))
    sheet2 = Image.open(resolve_concept_path("Gemini_Generated_Image_qt4xijqt4xijqt4x (1).jfif"))
    hud_sheet = Image.open(resolve_concept_path("Gemini_Generated_Image_1nqlyk1nqlyk1nql.jfif"))

    for cls_id, box in SHEET1_PORTRAITS.items():
        portrait = build_portrait(sheet1, box, CLASS_COLORS[cls_id], size=256)
        portrait.save(portraits_dir / f"{cls_id}.png", "PNG", optimize=True)

    for cls_id, box in SHEET2_PORTRAITS.items():
        portrait = build_portrait(sheet2, box, CLASS_COLORS[cls_id], size=256)
        portrait.save(portraits_dir / f"{cls_id}.png", "PNG", optimize=True)

    cavern_crop = hud_sheet.crop((994, 714, 1292, 854)).convert("RGB")
    cw, ch = cavern_crop.size
    target_ratio = 320.0 / 180.0
    if cw / ch > target_ratio:
        new_w = int(round(ch * target_ratio))
        x0 = (cw - new_w) // 2
        cavern_crop = cavern_crop.crop((x0, 0, x0 + new_w, ch))
    else:
        new_h = int(round(cw / target_ratio))
        y0 = (ch - new_h) // 2
        cavern_crop = cavern_crop.crop((0, y0, cw, y0 + new_h))
    cavern_thumb = cavern_crop.resize((320, 180), Image.Resampling.LANCZOS).convert("RGBA")
    draw = ImageDraw.Draw(cavern_thumb)
    draw.rectangle((1, 1, 318, 178), outline=(34, 211, 238, 160), width=2)
    draw.rectangle((0, 0, 319, 179), outline=(9, 11, 16, 255), width=2)
    cavern_thumb.save(maps_dir / "cavern_preview.png", "PNG", optimize=True)


# ---------------------------------------------------------------------------
# Procedural Comic-Ink Generators for Plasma Foundry & Cryo-Nexus
# ---------------------------------------------------------------------------

def _seamless_noise(size: int, seed: int, sigma: float = 10.0) -> np.ndarray:
    """Return seamless periodic noise normalized to [-1, 1]."""
    rng = np.random.default_rng(seed)
    raw = rng.standard_normal((size, size)).astype(np.float32)
    smooth = ndimage.gaussian_filter(raw, sigma=sigma, mode="wrap")
    fine = ndimage.gaussian_filter(raw, sigma=max(1.5, sigma * 0.25), mode="wrap")
    comb = 0.7 * smooth + 0.3 * fine
    mx = max(float(np.max(np.abs(comb))), 1e-5)
    return comb / mx


def _add_glow_layer(base: Image.Image, draw_fn, blur: float = 10.0, strength: float = 1.0) -> Image.Image:
    """Draw emissive neon shapes on a transparent layer, blur, and alpha-composite."""
    glow = Image.new("RGBA", base.size, (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    draw_fn(gdraw)
    if blur > 0:
        glow = glow.filter(ImageFilter.GaussianBlur(radius=blur))
    if strength != 1.0:
        arr = np.asarray(glow, dtype=np.float32)
        arr[:, :, 3] = np.clip(arr[:, :, 3] * strength, 0, 255)
        glow = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
    return Image.alpha_composite(base, glow)


def _apply_surface_grit(img: Image.Image, seed: int, amount: float = 14.0, mask_alpha: bool = True) -> Image.Image:
    """Apply subtle comic grit & weathering inside opaque pixels."""
    arr = np.asarray(img, dtype=np.float32)
    h, w, _ = arr.shape
    noise = _seamless_noise(max(h, w), seed=seed, sigma=8.0)[:h, :w]
    delta = noise[:, :, None] * amount
    if mask_alpha:
        alpha_factor = (arr[:, :, 3:4] / 255.0)
        arr[:, :, :3] = np.clip(arr[:, :, :3] + delta * alpha_factor, 0, 255)
    else:
        arr[:, :, :3] = np.clip(arr[:, :, :3] + delta, 0, 255)
    return Image.fromarray(arr.astype(np.uint8), mode="RGBA")


def _draw_rivets(draw: ImageDraw.ImageDraw, pts: list[tuple[int, int]], r: int = 5, fill=(72, 78, 92, 255)) -> None:
    for x, y in pts:
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill, outline=INK, width=2)


def _draw_crack(draw: ImageDraw.ImageDraw, pts: list[tuple[int, int]], width: int = 3, color=(15, 16, 22, 210)) -> None:
    draw.line(pts, fill=color, width=width, joint="curve")


def save_optimized_png(img: Image.Image, path: Path, quantize_colors: int = 0) -> None:
    """Save crisp RGBA/RGB PNG with adaptive quantization for tiny download size."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if quantize_colors > 0:
        if img.mode == "RGBA":
            # FASTOCTREE preserves full alpha channel while cutting PNG size 60-75%
            q = img.quantize(colors=quantize_colors, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
            q.save(path, "PNG", optimize=True, compress_level=9)
            return
        q = img.convert("RGB").quantize(colors=quantize_colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)
        q.save(path, "PNG", optimize=True, compress_level=9)
        return
    img.save(path, "PNG", optimize=True, compress_level=9)


def _premul_resize(img: Image.Image, target_size: tuple[int, int]) -> Image.Image:
    """Resize RGBA image in premultiplied-alpha space to prevent dark edge halos."""
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32)
    a = arr[:, :, 3:4] / 255.0
    premul = np.concatenate([arr[:, :, :3] * a, arr[:, :, 3:4]], axis=2)
    premul_u8 = np.clip(np.round(premul), 0, 255).astype(np.uint8)
    resized = Image.fromarray(premul_u8, mode="RGBA").resize(target_size, Image.Resampling.LANCZOS)
    r_arr = np.asarray(resized, dtype=np.float32)
    ra = r_arr[:, :, 3:4] / 255.0
    safe_a = np.maximum(ra, 1.0 / 255.0)
    unpremul_rgb = np.where(ra > 0.004, r_arr[:, :, :3] / safe_a, 0.0)
    out = np.concatenate([np.clip(np.round(unpremul_rgb), 0, 255), np.clip(np.round(r_arr[:, :, 3:4]), 0, 255)], axis=2)
    return Image.fromarray(out.astype(np.uint8), mode="RGBA")


def clean_green_fringe_rgba(img: Image.Image, protect_green: bool = False) -> Image.Image:
    """Remove residual green-screen halo/spill along sprite outer edges & pockets."""
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32)
    r, g, b, a = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2], arr[:, :, 3]
    alpha_f = a / 255.0
    transparent = alpha_f < 0.08
    edge_band = ndimage.binary_dilation(transparent, iterations=3) & (alpha_f > 0.01)

    green_excess = g - np.maximum(r, b)
    if protect_green:
        # Only strip bright neon-lime chroma spill on semi-transparent fringe for Medic
        bad_alpha = edge_band & (alpha_f < 0.72) & (green_excess > 45.0) & (r < 110.0) & (b < 110.0)
        a[bad_alpha] = 0.0
        spill = edge_band & (alpha_f < 0.88) & (green_excess > 30.0) & (r < 90.0)
        g[spill] = np.maximum(r[spill], b[spill]) * 1.15
    else:
        # Remove lime-green fringe pixels around non-green sprites (brawler gauntlets, hunter coat, glitcher, jester)
        pure_lime_fringe = edge_band & (green_excess > 26.0) & (g > 75.0) & (b < 115.0) & (alpha_f < 0.92)
        a[pure_lime_fringe] *= np.clip(1.0 - (green_excess[pure_lime_fringe] - 22.0) / 55.0, 0.0, 1.0)
        # Also kill isolated interior bright-green pockets on non-green characters
        lime_pocket = (green_excess > 42.0) & (g > 95.0) & (r < 135.0) & (b < 95.0)
        a[lime_pocket & ndimage.binary_dilation(transparent, iterations=5)] = 0.0

        # Despill green channel along outer edge band
        cap = np.maximum(r, b) * 0.98 + 4.0
        despill = edge_band & (g > cap)
        g[despill] = cap[despill]

        # Warm orange/yellow edges (e.g. brawler gauntlets) often pick up chartreuse fringe
        chartreuse = edge_band & (r > 95.0) & (b < 75.0) & (g > r * 0.72)
        g[chartreuse] = np.minimum(g[chartreuse], r[chartreuse] * 0.66)

        # Darken semi-transparent comic-ink outer rim slightly for crisp silhouette
        ink_rim = edge_band & (alpha_f < 0.75) & (np.maximum(r, b) < 75.0)
        r[ink_rim] *= 0.72
        g[ink_rim] *= 0.72
        b[ink_rim] *= 0.72

    # Clean tiny stray alpha specks
    a[a < 18.0] = 0.0
    out = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255), np.clip(a, 0, 255)], axis=2)
    return Image.fromarray(np.round(out).astype(np.uint8), mode="RGBA")


def comic_ink_hd_upscale(
    img: Image.Image,
    target_size: tuple[int, int],
    sharpen_amount: float = 0.65,
    sat_boost: float = 1.08,
    seamless: bool = False,
) -> Image.Image:
    """Upscale comic-ink art cleanly with premultiplied Lanczos, contour crisping & subtle neon pop."""
    rgba = img.convert("RGBA")
    if seamless:
        # Tile 3x3 before resizing so Lanczos filter wraps seamlessly across borders!
        w, h = rgba.size
        tiled = Image.new("RGBA", (w * 3, h * 3))
        for dy in range(3):
            for dx in range(3):
                tiled.paste(rgba, (dx * w, dy * h))
        tw, th = target_size
        resized_tiled = tiled.resize((tw * 3, th * 3), Image.Resampling.LANCZOS)
        up = resized_tiled.crop((tw, th, tw * 2, th * 2))
    else:
        up = _premul_resize(rgba, target_size)

    arr = np.asarray(up, dtype=np.float32)
    rgb = arr[:, :, :3]
    alpha = arr[:, :, 3]

    # Multi-scale unsharp mask (preserves crisp comic ink lines without ringing)
    mode = "wrap" if seamless else "nearest"
    blur_fine = np.stack([ndimage.gaussian_filter(rgb[:, :, c], sigma=0.85, mode=mode) for c in range(3)], axis=2)
    blur_mid = np.stack([ndimage.gaussian_filter(rgb[:, :, c], sigma=1.8, mode=mode) for c in range(3)], axis=2)
    detail = (rgb - blur_fine) * sharpen_amount + (rgb - blur_mid) * (sharpen_amount * 0.25)
    # Gate sharpening on opaque pixels so transparent fringes stay clean
    opaque_mask = np.clip((alpha - 24.0) / 180.0, 0.0, 1.0)[:, :, None]
    rgb = np.clip(rgb + detail * opaque_mask, 0.0, 255.0)

    # Subtle saturation boost for vibrant neon accents
    luma = 0.299 * rgb[:, :, 0:1] + 0.587 * rgb[:, :, 1:2] + 0.114 * rgb[:, :, 2:3]
    rgb = np.clip(luma + (rgb - luma) * sat_boost, 0.0, 255.0)

    # Crisp dark comic-ink outlines slightly while preserving anti-aliasing
    if not seamless:
        alpha_clean = np.clip((alpha - 12.0) * (255.0 / 236.0), 0.0, 255.0)
        alpha = np.where(alpha < 10.0, 0.0, alpha_clean)
    else:
        alpha = np.full_like(alpha, 255.0)

    out = np.concatenate([np.round(rgb), np.round(alpha[:, :, None])], axis=2).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


def build_foundry_tiles(size: int = 128) -> None:
    """Generate 5 HD comic-ink tiles for Plasma Foundry (crimson & molten orange)."""
    tiles_dir = ASSETS_DIR / "tiles"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    S = 384  # 3x supersampled canvas for crisp 128x128 output

    # 1. foundry_floor.png — forged dark steel deck plates with subtle ember seam & rivets
    floor = Image.new("RGBA", (S, S), (30, 26, 29, 255))
    n1 = _seamless_noise(S, seed=101, sigma=14.0)
    n2 = _seamless_noise(S, seed=102, sigma=4.0)
    f_arr = np.asarray(floor, dtype=np.float32)
    f_arr[:, :, 0] += n1 * 9.0 + n2 * 4.0
    f_arr[:, :, 1] += n1 * 6.0 + n2 * 3.0
    f_arr[:, :, 2] += n1 * 7.0 + n2 * 3.0
    floor = Image.fromarray(np.clip(f_arr, 0, 255).astype(np.uint8), mode="RGBA")
    d = ImageDraw.Draw(floor)
    # Recessed 2x2 dark plate grid (border-aligned for seamless tiling)
    for pos in (0, S // 2):
        d.line([(0, pos), (S, pos)], fill=(14, 12, 16, 255), width=6)
        d.line([(pos, 0), (pos, S)], fill=(14, 12, 16, 255), width=6)
        d.line([(0, pos + 5), (S, pos + 5)], fill=(52, 43, 47, 160), width=2)
        d.line([(pos + 5, 0), (pos + 5, S)], fill=(52, 43, 47, 160), width=2)
    # Subtle bevelled center plate & muted forge grate
    d.rectangle((26, 26, S // 2 - 26, S // 2 - 26), outline=(38, 32, 36, 110), width=2)
    d.rectangle((S // 2 + 26, S // 2 + 26, S - 26, S - 26), outline=(38, 32, 36, 110), width=2)
    _draw_rivets(
        d,
        [(20, 20), (S // 2 - 20, 20), (20, S // 2 - 20), (S // 2 - 20, S // 2 - 20),
         (S // 2 + 20, 20), (S - 20, 20), (S // 2 + 20, S // 2 - 20), (S - 20, S // 2 - 20),
         (20, S // 2 + 20), (S // 2 - 20, S // 2 + 20), (20, S - 20), (S // 2 - 20, S - 20),
         (S // 2 + 20, S // 2 + 20), (S - 20, S // 2 + 20), (S // 2 + 20, S - 20), (S - 20, S - 20)],
        r=3,
        fill=(44, 38, 42, 200),
    )
    # Subtle recessed vent in one quadrant (low contrast for arena readability)
    for gx in range(S // 2 + 54, S - 54, 18):
        d.line([(gx, 54), (gx, 116)], fill=(19, 15, 18, 175), width=6)
        d.line([(gx, 56), (gx, 114)], fill=(86, 36, 24, 55), width=2)
    d.rectangle((S // 2 + 46, 50, S - 46, 120), outline=(18, 15, 19, 160), width=3)
    _draw_crack(d, [(72, 244), (104, 262), (126, 290)], width=3)
    _draw_crack(d, [(250, 268), (288, 250), (314, 266)], width=3)
    save_optimized_png(floor.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "foundry_floor.png")

    # 2. foundry_wall.png — 2.5D heavy blast wall with glowing molten crimson-orange vents
    wall = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(wall)
    # Outer dark armor silhouette
    d.rounded_rectangle((18, 16, S - 18, S - 16), radius=24, fill=(38, 32, 36, 255), outline=INK, width=10)
    # Top 2.5D cap face (brighter gunmetal + crimson wear)
    d.rounded_rectangle((28, 24, S - 28, 206), radius=16, fill=(64, 54, 58, 255), outline=INK, width=7)
    d.line([(44, 34), (S - 44, 34)], fill=(104, 86, 88, 180), width=5)
    # Top recessed armor plate
    d.polygon([(58, 52), (S - 58, 52), (S - 46, 178), (46, 178)], fill=(50, 42, 46, 255), outline=INK, width=5)
    # Front 2.5D vertical blast wall face
    d.polygon([(30, 202), (S - 30, 202), (S - 22, S - 24), (22, S - 24)], fill=(34, 28, 32, 255), outline=INK, width=7)
    # Vertical rib dividers
    for rx in (122, 262):
        d.line([(rx, 202), (rx, S - 24)], fill=INK, width=7)
        d.line([(rx + 5, 208), (rx + 5, S - 30)], fill=(78, 64, 66, 150), width=3)
    # Side bevel conduits
    d.rounded_rectangle((16, 76, 36, 290), radius=6, fill=(44, 36, 40, 255), outline=INK, width=5)
    d.rounded_rectangle((S - 36, 76, S - 16, 290), radius=6, fill=(44, 36, 40, 255), outline=INK, width=5)
    # Glow vents (base dark cutouts)
    vent_boxes = [(52, 246, 104, 322), (144, 246, 240, 322), (280, 246, 332, 322)]
    for bx0, by0, bx1, by1 in vent_boxes:
        d.rounded_rectangle((bx0, by0, bx1, by1), radius=8, fill=(24, 12, 14, 255), outline=INK, width=6)
    # Emissive molten plasma vents + side slits
    def draw_foundry_wall_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.line([(56, 198), (S - 56, 198)], fill=(255, 90, 30, 220), width=8)
        for bx0, by0, bx1, by1 in vent_boxes:
            for vy in range(by0 + 14, by1 - 8, 18):
                gd.line([(bx0 + 10, vy), (bx1 - 10, vy)], fill=(255, 72, 28, 255), width=10)
                gd.line([(bx0 + 14, vy), (bx1 - 14, vy)], fill=(255, 208, 96, 255), width=4)
        gd.line([(26, 108), (26, 258)], fill=(244, 63, 94, 230), width=7)
        gd.line([(S - 26, 108), (S - 26, 258)], fill=(244, 63, 94, 230), width=7)

    wall = _add_glow_layer(wall, draw_foundry_wall_glow, blur=9.0, strength=0.95)
    wall = _add_glow_layer(wall, draw_foundry_wall_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(wall)
    _draw_rivets(d, [(56, 70), (S - 56, 70), (56, 160), (S - 56, 160), (52, 220), (S - 52, 220)], r=5)
    _draw_crack(d, [(130, 74), (168, 108), (154, 140)], width=4)
    _draw_crack(d, [(270, 88), (242, 124)], width=4)
    wall = _apply_surface_grit(wall, seed=103, amount=12.0)
    save_optimized_png(wall.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "foundry_wall.png")

    # 3. foundry_crate.png — 2.5D heavy forge crate with molten crimson/orange X braces
    crate = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(crate)
    d.rounded_rectangle((26, 24, S - 26, S - 22), radius=18, fill=(42, 34, 38, 255), outline=INK, width=10)
    # Top face
    d.rounded_rectangle((36, 32, S - 36, 194), radius=10, fill=(66, 54, 58, 255), outline=INK, width=7)
    d.rectangle((56, 48, S - 56, 178), fill=(48, 38, 42, 255), outline=INK, width=5)
    # Front face (two panel doors)
    d.rectangle((36, 198, S - 36, S - 32), fill=(36, 28, 32, 255), outline=INK, width=7)
    d.line([(S // 2, 198), (S // 2, S - 32)], fill=INK, width=8)
    d.rectangle((50, 212, S // 2 - 12, S - 46), fill=(46, 36, 40, 255), outline=INK, width=5)
    d.rectangle((S // 2 + 12, 212, S - 50, S - 46), fill=(46, 36, 40, 255), outline=INK, width=5)

    def draw_foundry_crate_glow(gd: ImageDraw.ImageDraw) -> None:
        # Top X
        gd.line([(66, 58), (S - 66, 168)], fill=(239, 68, 68, 255), width=14)
        gd.line([(S - 66, 58), (66, 168)], fill=(239, 68, 68, 255), width=14)
        gd.line([(66, 58), (S - 66, 168)], fill=(253, 186, 116, 255), width=5)
        gd.line([(S - 66, 58), (66, 168)], fill=(253, 186, 116, 255), width=5)
        # Front twin X's
        for fx0, fx1 in ((60, S // 2 - 22), (S // 2 + 22, S - 60)):
            gd.line([(fx0, 224), (fx1, S - 58)], fill=(249, 115, 22, 255), width=12)
            gd.line([(fx1, 224), (fx0, S - 58)], fill=(249, 115, 22, 255), width=12)
            gd.line([(fx0, 224), (fx1, S - 58)], fill=(254, 215, 170, 255), width=4)
            gd.line([(fx1, 224), (fx0, S - 58)], fill=(254, 215, 170, 255), width=4)

    crate = _add_glow_layer(crate, draw_foundry_crate_glow, blur=8.0, strength=0.85)
    crate = _add_glow_layer(crate, draw_foundry_crate_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(crate)
    _draw_rivets(d, [(48, 44), (S - 48, 44), (48, 182), (S - 48, 182), (48, S - 42), (S - 48, S - 42)], r=5)
    crate = _apply_surface_grit(crate, seed=104, amount=10.0)
    save_optimized_png(crate.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "foundry_crate.png")

    # 4. foundry_bush.png — dense tangled dark forge pipes/vines + glowing ember fungi/vents
    bush = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(bush)
    rng = np.random.default_rng(204)
    # Dark charred thicket base
    for _ in range(18):
        ang = rng.uniform(0, 2 * math.pi)
        rad = rng.uniform(18, 96)
        cx = int(S / 2 + math.cos(ang) * rad)
        cy = int(S / 2 + math.sin(ang) * rad)
        rx = int(rng.uniform(44, 72))
        ry = int(rng.uniform(40, 66))
        d.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=(26, 20, 24, 255), outline=INK, width=7)
    # Tangled dark metallic/charred tendrils
    for i in range(22):
        a0 = i * (2 * math.pi / 22) + rng.uniform(-0.2, 0.2)
        p0 = (S / 2 + math.cos(a0) * rng.uniform(20, 60), S / 2 + math.sin(a0) * rng.uniform(20, 60))
        p1 = (S / 2 + math.cos(a0 + 0.5) * rng.uniform(90, 145), S / 2 + math.sin(a0 + 0.5) * rng.uniform(90, 145))
        p2 = (S / 2 + math.cos(a0 - 0.3) * rng.uniform(115, 162), S / 2 + math.sin(a0 - 0.3) * rng.uniform(115, 162))
        d.line([p0, p1, p2], fill=INK, width=18, joint="curve")
        shade = (44 + (i % 3) * 10, 32 + (i % 2) * 8, 36, 255)
        d.line([p0, p1, p2], fill=shade, width=10, joint="curve")

    # Ember spore caps & glowing vents
    embers = [
        (132, 132, 34), (252, 124, 28), (194, 186, 42),
        (114, 232, 26), (266, 238, 32), (186, 276, 24),
    ]
    def draw_foundry_bush_glow(gd: ImageDraw.ImageDraw) -> None:
        for ex, ey, er in embers:
            gd.ellipse((ex - er - 10, ey - er - 10, ex + er + 10, ey + er + 10), fill=(244, 63, 94, 150))
            gd.ellipse((ex - er, ey - er, ex + er, ey + er), fill=(255, 105, 30, 245))

    bush = _add_glow_layer(bush, draw_foundry_bush_glow, blur=12.0, strength=0.95)
    d = ImageDraw.Draw(bush)
    for ex, ey, er in embers:
        d.ellipse((ex - er, ey - er, ex + er, ey + er), fill=(225, 58, 28, 255), outline=INK, width=6)
        d.ellipse((ex - er * 0.68, ey - er * 0.68, ex + er * 0.45, ey + er * 0.45), fill=(255, 165, 52, 255))
        d.ellipse((ex - er * 0.32, ey - er * 0.38, ex + er * 0.15, ey + er * 0.08), fill=(254, 240, 138, 255))
    save_optimized_png(bush.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "foundry_bush.png")

    # 5. foundry_core.png — circular armored plasma crucible pedestal
    core = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(core)
    cx, cy = S // 2, S // 2
    d.ellipse((20, 20, S - 20, S - 20), fill=(36, 30, 34, 255), outline=INK, width=10)
    # 8 outer armor lugs
    for k in range(8):
        ang = k * math.pi / 4
        lx = cx + math.cos(ang) * 148
        ly = cy + math.sin(ang) * 148
        pts = []
        for da, dr in ((-0.18, -22), (0.18, -22), (0.14, 24), (-0.14, 24)):
            pts.append((cx + math.cos(ang + da) * (148 + dr), cy + math.sin(ang + da) * (148 + dr)))
        d.polygon(pts, fill=(58, 48, 52, 255), outline=INK, width=6)
    d.ellipse((54, 54, S - 54, S - 54), fill=(46, 38, 42, 255), outline=INK, width=7)
    d.ellipse((86, 86, S - 86, S - 86), fill=(24, 14, 18, 255), outline=INK, width=7)

    def draw_foundry_core_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.ellipse((96, 96, S - 96, S - 96), outline=(244, 63, 94, 255), width=16)
        gd.ellipse((116, 116, S - 116, S - 116), fill=(255, 115, 29, 255))
        gd.ellipse((142, 142, S - 142, S - 142), fill=(254, 240, 138, 255))

    core = _add_glow_layer(core, draw_foundry_core_glow, blur=12.0, strength=0.95)
    core = _add_glow_layer(core, draw_foundry_core_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(core)
    d.ellipse((114, 114, S - 114, S - 114), outline=INK, width=5)
    _draw_rivets(d, [(int(cx + math.cos(k * math.pi / 4 + 0.39) * 124), int(cy + math.sin(k * math.pi / 4 + 0.39) * 124)) for k in range(8)], r=5)
    core = _apply_surface_grit(core, seed=105, amount=10.0)
    save_optimized_png(core.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "foundry_core.png")


def build_nexus_tiles(size: int = 128) -> None:
    """Generate 5 comic-ink tiles for Cryo-Nexus (icy cryo-blue & violet cyber vault)."""
    tiles_dir = ASSETS_DIR / "tiles"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    S = 384

    # 1. nexus_floor.png — dark cryo-slate vault floor with subtle frost seams & circuit lines
    floor = Image.new("RGBA", (S, S), (22, 28, 40, 255))
    n1 = _seamless_noise(S, seed=201, sigma=14.0)
    n2 = _seamless_noise(S, seed=202, sigma=4.0)
    f_arr = np.asarray(floor, dtype=np.float32)
    f_arr[:, :, 0] += n1 * 5.0 + n2 * 2.5
    f_arr[:, :, 1] += n1 * 7.0 + n2 * 3.5
    f_arr[:, :, 2] += n1 * 11.0 + n2 * 5.0
    floor = Image.fromarray(np.clip(f_arr, 0, 255).astype(np.uint8), mode="RGBA")
    d = ImageDraw.Draw(floor)
    # Chamfered cyber-vault tile seams
    for pos in (0, S // 2):
        d.line([(0, pos), (S, pos)], fill=(11, 15, 24, 255), width=6)
        d.line([(pos, 0), (pos, S)], fill=(11, 15, 24, 255), width=6)
        d.line([(0, pos + 5), (S, pos + 5)], fill=(52, 74, 102, 140), width=2)
        d.line([(pos + 5, 0), (pos + 5, S)], fill=(52, 74, 102, 140), width=2)
    # Subtle muted cryo-slate circuit traces inside plates
    d.line([(40, 96), (96, 96), (118, 118), (152, 118)], fill=(48, 86, 122, 65), width=3)
    d.line([(234, 276), (284, 276), (308, 252), (342, 252)], fill=(78, 72, 126, 65), width=3)
    d.polygon([(S // 2 - 42, 42), (S // 2 - 18, 42), (S // 2 - 18, 66)], outline=(34, 48, 70, 115), width=2)
    d.polygon([(42, S - 42), (66, S - 42), (42, S - 66)], outline=(34, 48, 70, 115), width=2)
    _draw_crack(d, [(228, 62), (254, 92), (288, 104)], width=3, color=(12, 16, 26, 200))
    _draw_crack(d, [(74, 232), (104, 248), (116, 278)], width=3, color=(12, 16, 26, 200))
    save_optimized_png(floor.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "nexus_floor.png")

    # 2. nexus_wall.png — 2.5D sleek cryo-vault monolith with glowing cyan & violet strips
    wall = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(wall)
    # Outer monolith block
    d.rounded_rectangle((18, 16, S - 18, S - 16), radius=26, fill=(30, 38, 56, 255), outline=INK, width=10)
    # Top 2.5D frost-slate face
    d.rounded_rectangle((28, 24, S - 28, 208), radius=18, fill=(50, 64, 92, 255), outline=INK, width=7)
    d.polygon([(62, 48), (S - 62, 48), (S - 44, 180), (44, 180)], fill=(38, 49, 72, 255), outline=INK, width=5)
    # Front 2.5D armored skirt
    d.polygon([(30, 204), (S - 30, 204), (S - 22, S - 24), (22, S - 24)], fill=(24, 30, 46, 255), outline=INK, width=7)
    # Angled cyber-vault armor chevron on front face
    d.polygon([(78, 212), (S - 78, 212), (S - 118, S - 36), (118, S - 36)], fill=(34, 42, 64, 255), outline=INK, width=6)
    # Side cryo pylons
    d.rounded_rectangle((14, 72, 36, 294), radius=8, fill=(36, 46, 68, 255), outline=INK, width=5)
    d.rounded_rectangle((S - 36, 72, S - 14, 294), radius=8, fill=(36, 46, 68, 255), outline=INK, width=5)

    def draw_nexus_wall_glow(gd: ImageDraw.ImageDraw) -> None:
        # Bright cryo-cyan horizontal energy bar under top lip
        gd.line([(54, 198), (S - 54, 198)], fill=(56, 189, 248, 255), width=10)
        gd.line([(68, 198), (S - 68, 198)], fill=(186, 230, 253, 255), width=4)
        # Violet side pylons & core diamond on front plate
        gd.line([(25, 100), (25, 264)], fill=(139, 92, 246, 255), width=8)
        gd.line([(S - 25, 100), (S - 25, 264)], fill=(139, 92, 246, 255), width=8)
        gd.polygon([(S // 2, 238), (S // 2 + 28, 276), (S // 2, 314), (S // 2 - 28, 276)], fill=(56, 189, 248, 240))
        gd.polygon([(S // 2, 252), (S // 2 + 14, 276), (S // 2, 300), (S // 2 - 14, 276)], fill=(224, 242, 254, 255))

    wall = _add_glow_layer(wall, draw_nexus_wall_glow, blur=9.0, strength=0.95)
    wall = _add_glow_layer(wall, draw_nexus_wall_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(wall)
    d.polygon([(S // 2, 238), (S // 2 + 28, 276), (S // 2, 314), (S // 2 - 28, 276)], outline=INK, width=5)
    _draw_rivets(d, [(58, 66), (S - 58, 66), (58, 164), (S - 58, 164), (54, 232), (S - 54, 232)], r=5, fill=(76, 94, 128, 255))
    _draw_crack(d, [(112, 74), (144, 104), (132, 146)], width=4, color=(15, 20, 32, 200))
    wall = _apply_surface_grit(wall, seed=203, amount=10.0)
    save_optimized_png(wall.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "nexus_wall.png")

    # 3. nexus_crate.png — 2.5D cryo-containment cube with icy cyan/violet X braces
    crate = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(crate)
    d.rounded_rectangle((26, 24, S - 26, S - 22), radius=18, fill=(32, 40, 58, 255), outline=INK, width=10)
    d.rounded_rectangle((36, 32, S - 36, 194), radius=10, fill=(52, 66, 94, 255), outline=INK, width=7)
    d.rectangle((56, 48, S - 56, 178), fill=(36, 46, 68, 255), outline=INK, width=5)
    d.rectangle((36, 198, S - 36, S - 32), fill=(24, 32, 48, 255), outline=INK, width=7)
    d.line([(S // 2, 198), (S // 2, S - 32)], fill=INK, width=8)
    d.rectangle((50, 212, S // 2 - 12, S - 46), fill=(32, 42, 64, 255), outline=INK, width=5)
    d.rectangle((S // 2 + 12, 212, S - 50, S - 46), fill=(32, 42, 64, 255), outline=INK, width=5)

    def draw_nexus_crate_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.line([(66, 58), (S - 66, 168)], fill=(56, 189, 248, 255), width=14)
        gd.line([(S - 66, 58), (66, 168)], fill=(167, 139, 250, 255), width=14)
        gd.line([(66, 58), (S - 66, 168)], fill=(224, 242, 254, 255), width=5)
        gd.line([(S - 66, 58), (66, 168)], fill=(237, 233, 254, 255), width=5)
        for fx0, fx1 in ((60, S // 2 - 22), (S // 2 + 22, S - 60)):
            gd.line([(fx0, 224), (fx1, S - 58)], fill=(34, 211, 238, 255), width=12)
            gd.line([(fx1, 224), (fx0, S - 58)], fill=(34, 211, 238, 255), width=12)
            gd.line([(fx0, 224), (fx1, S - 58)], fill=(224, 242, 254, 255), width=4)
            gd.line([(fx1, 224), (fx0, S - 58)], fill=(224, 242, 254, 255), width=4)

    crate = _add_glow_layer(crate, draw_nexus_crate_glow, blur=8.0, strength=0.85)
    crate = _add_glow_layer(crate, draw_nexus_crate_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(crate)
    _draw_rivets(d, [(48, 44), (S - 48, 44), (48, 182), (S - 48, 182), (48, S - 42), (S - 48, S - 42)], r=5, fill=(76, 94, 128, 255))
    crate = _apply_surface_grit(crate, seed=204, amount=9.0)
    save_optimized_png(crate.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "nexus_crate.png")

    # 4. nexus_bush.png — dense icy cyber-fern & glowing cryo-cyan / violet crystals
    bush = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(bush)
    rng = np.random.default_rng(304)
    for _ in range(18):
        ang = rng.uniform(0, 2 * math.pi)
        rad = rng.uniform(16, 92)
        cx = int(S / 2 + math.cos(ang) * rad)
        cy = int(S / 2 + math.sin(ang) * rad)
        rx = int(rng.uniform(42, 68))
        ry = int(rng.uniform(38, 62))
        d.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=(22, 34, 52, 255), outline=INK, width=7)
    # Leaf blades radiating around cluster
    for i in range(20):
        ang = i * (2 * math.pi / 20) + rng.uniform(-0.12, 0.12)
        r0 = rng.uniform(55, 85)
        r1 = rng.uniform(135, 168)
        bx = S / 2 + math.cos(ang) * r0
        by = S / 2 + math.sin(ang) * r0
        tx = S / 2 + math.cos(ang) * r1
        ty = S / 2 + math.sin(ang) * r1
        px = -math.sin(ang) * 20
        py = math.cos(ang) * 20
        leaf_col = (34, 68, 96, 255) if i % 2 == 0 else (48, 52, 98, 255)
        d.polygon([(bx - px, by - py), (tx, ty), (bx + px, by + py)], fill=leaf_col, outline=INK, width=6)

    crystals = [
        (140, 126, 30, (56, 189, 248)),
        (246, 134, 28, (167, 139, 250)),
        (194, 188, 38, (103, 232, 249)),
        (124, 238, 26, (167, 139, 250)),
        (256, 242, 30, (56, 189, 248)),
        (188, 274, 24, (192, 132, 252)),
    ]
    def draw_nexus_bush_glow(gd: ImageDraw.ImageDraw) -> None:
        for cx0, cy0, cr, col in crystals:
            gd.ellipse((cx0 - cr - 12, cy0 - cr - 12, cx0 + cr + 12, cy0 + cr + 12), fill=(col[0], col[1], col[2], 140))

    bush = _add_glow_layer(bush, draw_nexus_bush_glow, blur=12.0, strength=0.95)
    d = ImageDraw.Draw(bush)
    for cx0, cy0, cr, col in crystals:
        pts = [(cx0, cy0 - cr), (cx0 + int(cr * 0.72), cy0 - int(cr * 0.15)), (cx0 + int(cr * 0.48), cy0 + int(cr * 0.78)), (cx0 - int(cr * 0.48), cy0 + int(cr * 0.78)), (cx0 - int(cr * 0.72), cy0 - int(cr * 0.15))]
        d.polygon(pts, fill=col + (255,), outline=INK, width=6)
        inner = [(cx0, cy0 - int(cr * 0.65)), (cx0 + int(cr * 0.35), cy0), (cx0, cy0 + int(cr * 0.45)), (cx0 - int(cr * 0.35), cy0)]
        d.polygon(inner, fill=(224, 242, 254, 235))
    save_optimized_png(bush.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "nexus_bush.png")

    # 5. nexus_core.png — circular cyber-vault stasis pedestal
    core = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(core)
    cx, cy = S // 2, S // 2
    d.ellipse((20, 20, S - 20, S - 20), fill=(28, 36, 54, 255), outline=INK, width=10)
    for k in range(8):
        ang = k * math.pi / 4
        pts = []
        for da, dr in ((-0.18, -22), (0.18, -22), (0.14, 24), (-0.14, 24)):
            pts.append((cx + math.cos(ang + da) * (148 + dr), cy + math.sin(ang + da) * (148 + dr)))
        d.polygon(pts, fill=(52, 66, 94, 255), outline=INK, width=6)
    d.ellipse((54, 54, S - 54, S - 54), fill=(36, 48, 72, 255), outline=INK, width=7)
    d.ellipse((86, 86, S - 86, S - 86), fill=(16, 22, 36, 255), outline=INK, width=7)

    def draw_nexus_core_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.ellipse((96, 96, S - 96, S - 96), outline=(167, 139, 250, 255), width=16)
        gd.ellipse((116, 116, S - 116, S - 116), fill=(56, 189, 248, 255))
        gd.ellipse((142, 142, S - 142, S - 142), fill=(224, 242, 254, 255))

    core = _add_glow_layer(core, draw_nexus_core_glow, blur=12.0, strength=0.95)
    core = _add_glow_layer(core, draw_nexus_core_glow, blur=0.0, strength=1.0)
    d = ImageDraw.Draw(core)
    d.ellipse((114, 114, S - 114, S - 114), outline=INK, width=5)
    _draw_rivets(d, [(int(cx + math.cos(k * math.pi / 4 + 0.39) * 124), int(cy + math.sin(k * math.pi / 4 + 0.39) * 124)) for k in range(8)], r=5, fill=(76, 94, 128, 255))
    core = _apply_surface_grit(core, seed=205, amount=9.0)
    save_optimized_png(core.resize((size, size), Image.Resampling.LANCZOS), tiles_dir / "nexus_core.png")


def build_map_preview_diorama(theme: str, out_path: Path) -> None:
    """Compose a 320x180 2.5D top-down mini-arena preview using the theme's tiles."""
    tiles_dir = ASSETS_DIR / "tiles"
    W, H = 960, 540  # 3x supersampled -> 320x180
    T = 96

    floor = Image.open(tiles_dir / f"{theme}_floor.png").convert("RGBA").resize((T, T), Image.Resampling.LANCZOS)
    wall = Image.open(tiles_dir / f"{theme}_wall.png").convert("RGBA").resize((T, T), Image.Resampling.LANCZOS)
    crate = Image.open(tiles_dir / f"{theme}_crate.png").convert("RGBA").resize((T, T), Image.Resampling.LANCZOS)
    bush = Image.open(tiles_dir / f"{theme}_bush.png").convert("RGBA").resize((T, T), Image.Resampling.LANCZOS)
    core = Image.open(tiles_dir / f"{theme}_core.png").convert("RGBA").resize((T, T), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (W, H), (14, 16, 22, 255))
    for gy in range(0, H, T):
        for gx in range(0, W, T):
            canvas.paste(floor, (gx, gy))

    # Dramatic ambient glow pool around core & corners
    if theme == "foundry":
        glow_col = (255, 88, 32, 115)
        rim_col = (249, 115, 22, 185)
        sec_col = (225, 29, 72, 90)
    elif theme == "cavern":
        glow_col = (34, 230, 255, 115)
        rim_col = (34, 211, 238, 185)
        sec_col = (34, 245, 154, 95)
    else:
        glow_col = (56, 189, 248, 115)
        rim_col = (56, 189, 248, 185)
        sec_col = (167, 139, 250, 95)

    def draw_ambient(gd: ImageDraw.ImageDraw) -> None:
        gd.ellipse((W // 2 - 140, H // 2 - 140, W // 2 + 140, H // 2 + 140), fill=glow_col)
        gd.ellipse((40, 40, 260, 260), fill=sec_col)
        gd.ellipse((W - 260, H - 260, W - 40, H - 40), fill=sec_col)

    canvas = _add_glow_layer(canvas, draw_ambient, blur=36.0, strength=0.95)

    # Drop shadow helper for 2.5D depth
    def stamp_with_shadow(tile_img: Image.Image, x: int, y: int, scale: float = 1.0) -> None:
        tw = int(round(tile_img.width * scale))
        th = int(round(tile_img.height * scale))
        spr = tile_img.resize((tw, th), Image.Resampling.LANCZOS) if scale != 1.0 else tile_img
        sh = Image.new("RGBA", (tw + 24, th + 24), (0, 0, 0, 0))
        alpha_ch = spr.split()[3]
        black = Image.new("RGBA", (tw, th), (0, 0, 0, 140))
        sh.paste(black, (12, 16), alpha_ch)
        sh = sh.filter(ImageFilter.GaussianBlur(radius=6))
        canvas.alpha_composite(sh, (x - 8, y - 6))
        canvas.alpha_composite(spr, (x, y))

    # Perimeter top wall strip + symmetrical interior tactical cover
    for gx in range(0, W, T):
        stamp_with_shadow(wall, gx, -22)
    for px, py in ((160, 128), (160, 224), (W - 160 - T, 128), (W - 160 - T, 224)):
        stamp_with_shadow(wall, px, py)

    # Symmetrical bushes on flanks
    for bx, by in ((42, 136), (42, 232), (W - 42 - T, 136), (W - 42 - T, 232)):
        stamp_with_shadow(bush, bx, by)

    # Symmetrical crates near lanes
    for cx0, cy0 in ((286, 98), (286, 344), (W - 286 - T, 98), (W - 286 - T, 344)):
        stamp_with_shadow(crate, cx0, cy0, scale=0.9)

    # Central objective core pedestal + floating energy crystal
    stamp_with_shadow(core, (W - 132) // 2, (H - 132) // 2, scale=1.375)
    energy_core_path = tiles_dir / "energy_core.png"
    if energy_core_path.exists():
        ec = Image.open(energy_core_path).convert("RGBA").resize((68, 68), Image.Resampling.LANCZOS)
        canvas.alpha_composite(ec, ((W - 68) // 2, (H - 78) // 2))

    # Subtle vignette + neon rim
    arr = np.asarray(canvas, dtype=np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    dist = np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2)
    vig = np.clip(1.0 - 0.35 * np.maximum(dist - 0.55, 0.0), 0.55, 1.0)
    arr[:, :, :3] *= vig[:, :, None]
    thumb = Image.fromarray(np.clip(np.round(arr), 0, 255).astype(np.uint8), mode="RGBA").resize((320, 180), Image.Resampling.LANCZOS)

    draw = ImageDraw.Draw(thumb)
    draw.rectangle((1, 1, 318, 178), outline=rim_col, width=2)
    draw.rectangle((0, 0, 319, 179), outline=(9, 11, 16, 255), width=2)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    save_optimized_png(thumb, out_path)


def process_sprites_1_4(sheet_path: Path) -> None:
    """Process 2x2 green-screen sheet for brawler, mech, medic, assassin -> 128x128."""
    sprites_dir = ASSETS_DIR / "sprites"
    sprites_dir.mkdir(parents=True, exist_ok=True)
    img = Image.open(sheet_path)
    cells = slice_grid(img, cols=2, rows=2, inset=4)
    for name, cell in zip(["brawler", "mech", "medic", "assassin"], cells):
        keyed = chroma_key_rgba(cell, key="green", strict_thresh=95.0, soft_thresh=22.0)
        final = trim_and_pad(keyed, (128, 128), padding_ratio=0.05, bottom_align=True)
        final.save(sprites_dir / f"{name}.png", "PNG", optimize=True)


def process_sprites_5_8(sheet_path: Path, key: str = "green") -> None:
    """Process 2x2 sheet for hunter, hazard, jester, glitcher -> 128x128."""
    sprites_dir = ASSETS_DIR / "sprites"
    sprites_dir.mkdir(parents=True, exist_ok=True)
    img = Image.open(sheet_path)
    cells = slice_grid(img, cols=2, rows=2, inset=4)
    for name, cell in zip(["hunter", "hazard", "jester", "glitcher"], cells):
        keyed = chroma_key_rgba(cell, key=key, strict_thresh=95.0, soft_thresh=22.0)
        final = trim_and_pad(keyed, (128, 128), padding_ratio=0.05, bottom_align=True)
        final.save(sprites_dir / f"{name}.png", "PNG", optimize=True)


def process_cavern_tiles(sheet_path: Path) -> None:
    """Process 3x2 magenta-screen Neon Sub-Cavern tile sheet -> 96x96 PNGs."""
    tiles_dir = ASSETS_DIR / "tiles"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    img = Image.open(sheet_path)
    cells = slice_grid(img, cols=3, rows=2, inset=4)

    floor_tile = extract_floor_tile(
        cells[0],
        key="magenta",
        target_size=(96, 96),
        crop_box_frac=(0.14, 0.36, 0.86, 0.90),
        seamless_blend_px=18,
        blend_floor=0.0,
    )
    floor_tile.save(tiles_dir / "cavern_floor.png", "PNG", optimize=True)

    for idx, name, pad in [
        (1, "cavern_wall", 0.03),
        (2, "cavern_crate", 0.05),
        (3, "cavern_bush", 0.03),
        (4, "cavern_core", 0.04),
        (5, "energy_core", 0.12),
    ]:
        keyed = chroma_key_rgba(cells[idx], key="magenta", strict_thresh=95.0, soft_thresh=22.0)
        final = trim_and_pad(keyed, (96, 96), padding_ratio=pad, bottom_align=False)
        final.save(tiles_dir / f"{name}.png", "PNG", optimize=True)


def process_void_tiles(sheet_path: Path) -> None:
    """Process 3x2 green-screen Underbelly Void sheet -> 96x96 tiles + 320x180 void_preview."""
    tiles_dir = ASSETS_DIR / "tiles"
    maps_dir = ASSETS_DIR / "maps"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    maps_dir.mkdir(parents=True, exist_ok=True)

    img = Image.open(sheet_path)
    cells = slice_grid(img, cols=3, rows=2, inset=4)

    floor_tile = extract_floor_tile(
        cells[0],
        key="green",
        target_size=(96, 96),
        crop_box_frac=(0.035, 0.035, 0.965, 0.965),
        seamless_blend_px=6,
        blend_floor=0.35,
    )
    floor_tile.save(tiles_dir / "void_floor.png", "PNG", optimize=True)

    for idx, name, pad in [
        (1, "void_wall", 0.03),
        (2, "void_crate", 0.05),
        (3, "void_bush", 0.03),
        (4, "void_core", 0.04),
    ]:
        keyed = chroma_key_rgba(cells[idx], key="green", strict_thresh=95.0, soft_thresh=22.0)
        final = trim_and_pad(keyed, (96, 96), padding_ratio=pad, bottom_align=False)
        final.save(tiles_dir / f"{name}.png", "PNG", optimize=True)

    preview_keyed = chroma_key_rgba(cells[5], key="green", strict_thresh=95.0, soft_thresh=20.0)
    bbox = preview_keyed.getbbox()
    if bbox is not None:
        cropped = preview_keyed.crop(bbox).convert("RGB")
        cw, ch = cropped.size
        cropped = cropped.crop((int(cw * 0.04), int(ch * 0.04), int(cw * 0.96), int(ch * 0.94)))
    else:
        cropped = cells[5].convert("RGB")

    cw, ch = cropped.size
    target_ratio = 320.0 / 180.0
    if cw / ch > target_ratio:
        new_w = int(round(ch * target_ratio))
        x0 = (cw - new_w) // 2
        cropped = cropped.crop((x0, 0, x0 + new_w, ch))
    else:
        new_h = int(round(cw / target_ratio))
        y0 = (ch - new_h) // 2
        cropped = cropped.crop((0, y0, cw, y0 + new_h))

    void_thumb = cropped.resize((320, 180), Image.Resampling.LANCZOS).convert("RGBA")
    draw = ImageDraw.Draw(void_thumb)
    draw.rectangle((1, 1, 318, 178), outline=(251, 146, 60, 160), width=2)
    draw.rectangle((0, 0, 319, 179), outline=(9, 11, 16, 255), width=2)
    void_thumb.save(maps_dir / "void_preview.png", "PNG", optimize=True)


def generate_foundry_and_nexus(size: int = 128) -> None:
    """Generate foundry & nexus HD tiles and 320x180 map previews."""
    build_foundry_tiles(size=size)
    build_nexus_tiles(size=size)
    build_map_preview_diorama("foundry", ASSETS_DIR / "maps" / "foundry_preview.png")
    build_map_preview_diorama("nexus", ASSETS_DIR / "maps" / "nexus_preview.png")


def generate_pwa_icons() -> None:
    """Render studio-grade 1024x1024 supersampled GXU Cyber-Brawl PWA icons (512 & 192)."""
    icons_dir = ASSETS_DIR / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    S = 1024
    cx, cy = S // 2, S // 2

    # Base dark obsidian-navy gradient backdrop (full-bleed for maskable PWA icons)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    dist = np.sqrt(((xx - cx) / (S * 0.52)) ** 2 + ((yy - cy) / (S * 0.52)) ** 2)
    bg = np.zeros((S, S, 4), dtype=np.float32)
    bg[:, :, 0] = np.clip(14.0 + (1.0 - np.clip(dist, 0.0, 1.2)) * 18.0, 6.0, 42.0)
    bg[:, :, 1] = np.clip(20.0 + (1.0 - np.clip(dist, 0.0, 1.2)) * 32.0, 10.0, 66.0)
    bg[:, :, 2] = np.clip(36.0 + (1.0 - np.clip(dist, 0.0, 1.2)) * 56.0, 18.0, 108.0)
    bg[:, :, 3] = 255.0
    canvas = Image.fromarray(bg.astype(np.uint8), mode="RGBA")
    # Draw translucent background circuit lines on an overlay and alpha-composite
    grid_overlay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd_bg = ImageDraw.Draw(grid_overlay)
    for offset in (-260, -130, 130, 260):
        gd_bg.line([(0, cy + offset), (S, cy + offset)], fill=(34, 211, 238, 28), width=3)
        gd_bg.line([(cx + offset, 0), (cx + offset, S)], fill=(192, 132, 252, 24), width=3)
    for k in range(-3, 4):
        x0 = cx + k * 145 - 300
        gd_bg.line([(x0, S), (x0 + 600, 0)], fill=(34, 211, 238, 16), width=14)
    canvas = Image.alpha_composite(canvas, grid_overlay)

    # Ambient radial neon aura behind emblem
    def draw_bg_aura(gd: ImageDraw.ImageDraw) -> None:
        gd.ellipse((cx - 340, cy - 340, cx + 340, cy + 340), fill=(34, 230, 255, 95))
        gd.ellipse((cx - 250, cy - 270, cx + 290, cy + 270), fill=(192, 132, 252, 85))
        gd.ellipse((cx - 290, cy - 120, cx + 290, cy + 310), fill=(255, 46, 189, 65))

    canvas = _add_glow_layer(canvas, draw_bg_aura, blur=72.0, strength=0.95)
    d = ImageDraw.Draw(canvas, "RGBA")

    # Outer octagonal armored cyber-chassis badge (fits inside maskable 80% safe circle)
    r_outer = 382
    oct_pts = []
    for k in range(8):
        ang = math.pi / 8 + k * (math.pi / 4)
        oct_pts.append((cx + math.cos(ang) * r_outer, cy + math.sin(ang) * r_outer))
    d.polygon(oct_pts, fill=(10, 15, 28, 245), outline=(6, 9, 16, 255), width=18)

    r_inner = 340
    oct_inner = []
    for k in range(8):
        ang = math.pi / 8 + k * (math.pi / 4)
        oct_inner.append((cx + math.cos(ang) * r_inner, cy + math.sin(ang) * r_inner))
    d.polygon(oct_inner, fill=(15, 24, 44, 255), outline=(34, 230, 255, 190), width=7)

    # Twin crossed cyberpunk energy blades / arena vectors behind core crystal
    def draw_blades_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.line([(cx - 222, cy + 176), (cx + 222, cy - 176)], fill=(255, 46, 189, 230), width=36)
        gd.line([(cx - 222, cy - 176), (cx + 222, cy + 176)], fill=(34, 230, 255, 230), width=36)

    canvas = _add_glow_layer(canvas, draw_blades_glow, blur=26.0, strength=0.95)
    d = ImageDraw.Draw(canvas, "RGBA")
    # Sharp comic-ink energy blade bars
    d.line([(cx - 224, cy + 178), (cx + 224, cy - 178)], fill=INK, width=44)
    d.line([(cx - 218, cy + 173), (cx + 218, cy - 173)], fill=(255, 46, 189, 255), width=26)
    d.line([(cx - 210, cy + 167), (cx + 210, cy - 167)], fill=(254, 205, 211, 255), width=9)

    d.line([(cx - 224, cy - 178), (cx + 224, cy + 178)], fill=INK, width=44)
    d.line([(cx - 218, cy - 173), (cx + 218, cy + 173)], fill=(34, 230, 255, 255), width=26)
    d.line([(cx - 210, cy - 167), (cx + 210, cy + 167)], fill=(224, 242, 254, 255), width=9)

    # Central glowing Energy Core Crystal (iconic Cyber-Brawl centerpiece)
    top = (cx, cy - 262)
    bot = (cx, cy + 262)
    left = (cx - 186, cy)
    right = (cx + 186, cy)
    core_t = (cx, cy - 142)
    core_b = (cx, cy + 142)
    core_l = (cx - 98, cy)
    core_r = (cx + 98, cy)

    def draw_crystal_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.polygon([top, right, bot, left], fill=(34, 230, 255, 235))
        gd.polygon([core_t, core_r, core_b, core_l], fill=(224, 242, 254, 255))

    canvas = _add_glow_layer(canvas, draw_crystal_glow, blur=36.0, strength=0.95)
    d = ImageDraw.Draw(canvas, "RGBA")

    # Outer dark comic-ink silhouette of crystal
    d.polygon([top, right, bot, left], fill=(20, 32, 62, 255), outline=INK, width=26)
    # 4 crisp outer beveled facets (zero gaps, vibrant cyberpunk palette)
    d.polygon([top, core_t, core_l, left], fill=(103, 232, 249, 255), outline=INK, width=12)
    d.polygon([top, right, core_r, core_t], fill=(56, 189, 248, 255), outline=INK, width=12)
    d.polygon([left, core_l, core_b, bot], fill=(14, 165, 233, 255), outline=INK, width=12)
    d.polygon([right, bot, core_b, core_r], fill=(168, 85, 247, 255), outline=INK, width=12)
    # Radiant inner prism facets
    d.polygon([core_t, core_r, core_b, core_l], fill=(125, 211, 252, 255), outline=INK, width=12)
    d.polygon([core_t, (cx, cy), core_l], fill=(224, 242, 254, 255))
    d.polygon([core_t, core_r, (cx, cy)], fill=(165, 243, 252, 255))
    d.polygon([core_l, (cx, cy), core_b], fill=(56, 189, 248, 255))
    d.polygon([(cx, cy), core_r, core_b], fill=(192, 132, 252, 255))
    d.polygon([(cx, cy - 72), (cx + 48, cy), (cx, cy + 72), (cx - 48, cy)], fill=(240, 253, 255, 255))

    # Crisp neon rim highlights on octagon corners
    def draw_rim_glow(gd: ImageDraw.ImageDraw) -> None:
        gd.polygon(oct_pts, outline=(34, 230, 255, 220), width=14)

    canvas = _add_glow_layer(canvas, draw_rim_glow, blur=16.0, strength=0.85)
    d = ImageDraw.Draw(canvas, "RGBA")
    d.polygon(oct_pts, outline=(103, 232, 249, 245), width=6)

    # Save crisp 32-bit RGBA PNGs (still tiny ~35KB + ~12KB!)
    icon_512 = canvas.resize((512, 512), Image.Resampling.LANCZOS)
    icon_192 = canvas.resize((192, 192), Image.Resampling.LANCZOS)
    save_optimized_png(icon_512, icons_dir / "pwa-512.png", quantize_colors=0)
    save_optimized_png(icon_192, icons_dir / "pwa-192.png", quantize_colors=0)


def upgrade_hd_assets(source_dir: Path | None = None) -> None:
    """Upscale & despill sprites -> 256x256, tiles -> 128x128, optimize portraits/maps, build PWA icons."""
    src_root = source_dir if source_dir is not None else ASSETS_DIR

    # 1. Sprites: clean green fringe + comic-ink HD upscale -> 256x256 full-color RGBA
    sprites_dir = ASSETS_DIR / "sprites"
    for cls_id in CLASS_COLORS:
        src_path = src_root / "sprites" / f"{cls_id}.png"
        if not src_path.exists():
            continue
        im = Image.open(src_path).convert("RGBA")
        cleaned = clean_green_fringe_rgba(im, protect_green=(cls_id == "medic"))
        upscaled = comic_ink_hd_upscale(cleaned, (256, 256), sharpen_amount=0.52, sat_boost=1.07, seamless=False)
        framed = trim_and_pad(upscaled, (256, 256), padding_ratio=0.045, bottom_align=True)
        save_optimized_png(framed, sprites_dir / f"{cls_id}.png", quantize_colors=0)

    # 2. Cavern, Void, and Energy Core tiles -> 128x128 full-color RGBA HD
    tiles_dir = ASSETS_DIR / "tiles"
    for biome in ("cavern", "void"):
        for kind in ("floor", "wall", "crate", "bush", "core"):
            src_path = src_root / "tiles" / f"{biome}_{kind}.png"
            if not src_path.exists():
                continue
            im = Image.open(src_path).convert("RGBA")
            is_floor = kind == "floor"
            if is_floor and biome == "cavern":
                arr = np.asarray(im.convert("RGB"), dtype=np.float32)
                th, tw, _ = arr.shape
                shifted = np.roll(np.roll(arr, th // 2, axis=0), tw // 2, axis=1)
                yy, xx = np.mgrid[0:th, 0:tw]
                dx = np.minimum(xx, tw - 1 - xx)
                dy = np.minimum(yy, th - 1 - yy)
                w_orig = np.clip(np.minimum(dx, dy).astype(np.float32) / 14.0, 0.0, 1.0)
                blended = w_orig[:, :, None] * arr + (1.0 - w_orig[:, :, None]) * shifted
                im = Image.fromarray(np.clip(np.round(blended), 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
            elif not is_floor:
                im = clean_green_fringe_rgba(im, protect_green=(biome == "cavern" and kind == "bush"))
            up = comic_ink_hd_upscale(
                im,
                (128, 128),
                sharpen_amount=0.42 if is_floor else 0.58,
                sat_boost=1.04 if is_floor else 1.09,
                seamless=is_floor,
            )
            save_optimized_png(up, tiles_dir / f"{biome}_{kind}.png", quantize_colors=0)

    ec_src = src_root / "tiles" / "energy_core.png"
    if ec_src.exists():
        ec = Image.open(ec_src).convert("RGBA")
        ec_up = comic_ink_hd_upscale(ec, (128, 128), sharpen_amount=0.62, sat_boost=1.12, seamless=False)
        save_optimized_png(ec_up, tiles_dir / "energy_core.png", quantize_colors=0)

    # 3. Foundry & Nexus procedural 3x supersampled -> 128x128 HD + crisp dioramas (including Cavern!)
    generate_foundry_and_nexus(size=128)
    build_map_preview_diorama("cavern", ASSETS_DIR / "maps" / "cavern_preview.png")

    # 4. Optimize opaque portraits & void map preview with smooth Floyd-Steinberg 256-color RGB
    for cls_id in CLASS_COLORS:
        p_src = src_root / "portraits" / f"{cls_id}.png"
        if p_src.exists():
            save_optimized_png(Image.open(p_src).convert("RGB"), ASSETS_DIR / "portraits" / f"{cls_id}.png", quantize_colors=256)

    for map_name in ("void_preview.png",):
        m_src = src_root / "maps" / map_name
        if m_src.exists():
            save_optimized_png(Image.open(m_src).convert("RGB"), ASSETS_DIR / "maps" / map_name, quantize_colors=256)

    # 5. Generate crisp PWA icons
    generate_pwa_icons()


def white_key_rgba(img: Image.Image, min_component_px: int = 24) -> Image.Image:
    """Flood-fill key solid near-white (#FFFFFF) backgrounds with clean anti-aliased edge unmixing."""
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    chroma = max_c - min_c
    luma = 0.299 * r + 0.587 * g + 0.114 * b

    # Candidate white/light-gray background pixels
    candidate_bg = (min_c > 218.0) & (chroma < 26.0)
    seed_mask = np.zeros((h, w), dtype=bool)
    seed_mask[0, :] = candidate_bg[0, :]
    seed_mask[-1, :] = candidate_bg[-1, :]
    seed_mask[:, 0] = candidate_bg[:, 0]
    seed_mask[:, -1] = candidate_bg[:, -1]

    # Enclosed pure-white pockets (e.g. between legs/coat) also key cleanly
    pure_pocket = (min_c > 240.0) & (chroma < 12.0)
    bg_mask = ndimage.binary_propagation(seed_mask | pure_pocket, mask=candidate_bg)

    near_bg = ndimage.binary_dilation(bg_mask, iterations=2)
    alpha = np.ones((h, w), dtype=np.float32)
    alpha[bg_mask] = 0.0

    # Soft anti-aliased edge ramp around white border
    fringe = near_bg & ~bg_mask & (luma > 165.0) & (chroma < 32.0)
    alpha[fringe] = np.clip((242.0 - luma[fringe]) / 76.0, 0.0, 1.0)

    # Remove tiny isolated dust specks
    fg_bin = alpha > 0.08
    labeled, num_features = ndimage.label(fg_bin)
    if num_features > 1:
        counts = np.bincount(labeled.ravel())
        keep = counts >= min_component_px
        keep[0] = False
        alpha[~keep[labeled]] = 0.0

    out_rgb = rgb.copy()
    edge_band = ndimage.binary_dilation(alpha < 0.05, iterations=2) & (alpha > 0.0) & (alpha < 0.96)
    if np.any(edge_band):
        a_s = alpha[edge_band][:, None]
        p_s = out_rgb[edge_band]
        unmixed = (p_s - (1.0 - a_s) * 255.0) / np.maximum(a_s, 0.16)
        out_rgb[edge_band] = np.clip(unmixed, 0.0, 255.0)

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def detect_cell_bg_mode(cell: Image.Image) -> str:
    """Detect whether a sprite cell uses green, magenta, or white background."""
    rgb = np.asarray(cell.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    border = np.concatenate([
        rgb[:4, :, :].reshape(-1, 3),
        rgb[-4:, :, :].reshape(-1, 3),
        rgb[:, :4, :].reshape(-1, 3),
        rgb[:, -4:, :].reshape(-1, 3),
    ], axis=0)
    mr, mg, mb = np.median(border, axis=0)
    if mg - max(mr, mb) > 40.0 and mg > 140.0:
        return "green"
    if min(mr, mb) - mg > 40.0 and mr > 140.0 and mb > 140.0:
        return "magenta"
    if min(mr, mg, mb) > 210.0:
        return "white"
    return "green"


def key_sprite_cell(cell: Image.Image, class_id: str) -> Image.Image:
    """Chroma-key a sprite cell (auto green/magenta/white) and prune stray border specks."""
    mode = detect_cell_bg_mode(cell)
    if mode == "white":
        keyed = white_key_rgba(cell, min_component_px=24)
    elif mode == "magenta":
        keyed = chroma_key_rgba(cell, key="magenta", strict_thresh=92.0, soft_thresh=22.0, min_component_px=24)
    else:
        # For Medic/Glitcher, use stricter chroma thresholds so emerald tanks/lime sparks never eat through
        strict = 122.0 if class_id in ("medic", "glitcher") else 94.0
        keyed = chroma_key_rgba(cell, key="green", strict_thresh=strict, soft_thresh=24.0, min_component_px=24)
        keyed = clean_green_fringe_rgba(keyed, protect_green=(class_id in ("medic", "glitcher")))

    # Prune tiny far-away stray specks while preserving floating drones/sparks
    arr = np.asarray(keyed, dtype=np.uint8)
    fg = arr[:, :, 3] > 20
    labeled, num_features = ndimage.label(fg)
    if num_features > 1:
        counts = np.bincount(labeled.ravel())
        counts[0] = 0
        main_label = int(np.argmax(counts))
        main_area = counts[main_label]
        near_main = ndimage.binary_dilation(labeled == main_label, iterations=40)
        for lbl in range(1, num_features + 1):
            if lbl == main_label:
                continue
            comp_mask = labeled == lbl
            if counts[lbl] < max(28, int(main_area * 0.003)) and not np.any(comp_mask & near_main):
                arr[:, :, 3][comp_mask] = 0
    return Image.fromarray(arr, mode="RGBA")


def pack_action_sprite_sheet(
    sheet_path: Path,
    out_path: Path,
    class_id: str,
    frame_size: int = 160,
    quantize_colors: int = 256,
) -> dict[str, object]:
    """Slice 2x2 action sheet, despill, height-normalize, bottom-center foot-align -> 640x160 strip."""
    raw = Image.open(sheet_path).convert("RGB")
    cells = slice_grid(raw, cols=2, rows=2, inset=6)
    keyed_frames: list[Image.Image] = []
    bboxes: list[tuple[int, int, int, int]] = []
    foot_cx_fracs: list[float] = []

    for cell in cells:
        k = key_sprite_cell(cell, class_id=class_id)
        bbox = k.getbbox()
        if bbox is None:
            # Fallback to existing idle sprite if a frame came out blank
            fallback = Image.open(ASSETS_DIR / "sprites" / f"{class_id}.png").convert("RGBA")
            k = fallback
            bbox = k.getbbox() or (0, 0, k.width, k.height)
        cropped = k.crop(bbox)
        arr = np.asarray(cropped, dtype=np.float32)
        ch, cw, _ = arr.shape
        # Compute horizontal center of mass of bottom 22% (feet) for jitter-free alignment
        foot_band = arr[max(0, int(ch * 0.78)):, :, 3]
        col_weights = np.sum(foot_band, axis=0)
        total_w = float(np.sum(col_weights))
        if total_w > 1e-3:
            foot_cx = float(np.sum(np.arange(cw, dtype=np.float32) * col_weights) / total_w)
        else:
            foot_cx = cw * 0.5
        keyed_frames.append(cropped)
        bboxes.append((0, 0, cw, ch))
        foot_cx_fracs.append(foot_cx / max(1, cw))

    # Height-normalize relative to Idle frame (frame 0) while keeping every pose cleanly inside 160x160
    idle_w, idle_h = keyed_frames[0].size
    target_h = frame_size * 0.88  # ~141px character height inside 160px cell
    base_scale = min(target_h / max(1, idle_h), (frame_size * 0.88) / max(1, idle_w))
    bottom_anchor_y = frame_size - 8  # Shared foot baseline y = 152 across all 4 frames

    strip = Image.new("RGBA", (frame_size * 4, frame_size), (0, 0, 0, 0))
    frame_info = []

    for idx, frame in enumerate(keyed_frames):
        fw, fh = frame.size
        max_w = frame_size - 10
        max_h = frame_size - 14
        scale = min(base_scale, max_w / max(1, fw), max_h / max(1, fh))
        nw = max(1, int(round(fw * scale)))
        nh = max(1, int(round(fh * scale)))
        resized = _premul_resize(frame, (nw, nh))

        foot_x_in_resized = foot_cx_fracs[idx] * nw
        cell_x0 = idx * frame_size
        ox = int(round(cell_x0 + frame_size * 0.5 - foot_x_in_resized))
        ox = max(cell_x0 + 3, min(cell_x0 + frame_size - nw - 3, ox))
        oy = max(4, bottom_anchor_y - nh)

        strip.alpha_composite(resized, (ox, oy))
        frame_info.append({"x": ox, "y": oy, "w": nw, "h": nh})

    save_optimized_png(strip, out_path, quantize_colors=quantize_colors)
    return {
        "classId": class_id,
        "path": str(out_path),
        "bytes": out_path.stat().st_size,
        "frames": frame_info,
    }


def sync_manifest_sheets(sheet_classes: list[str]) -> None:
    """Update public/assets/manifest.json with 640x160 sprite sheet entries."""
    manifest_path = ASSETS_DIR / "manifest.json"
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    data["version"] = "2.1.0"
    data["spriteSheetMeta"] = {
        "frameWidth": 160,
        "frameHeight": 160,
        "frameCount": 4,
        "layout": ["idle", "walkL", "walkR", "attack"],
        "sheetSize": [640, 160],
    }
    sheets = data.get("spriteSheets", {})
    for cls_id in sheet_classes:
        sheets[cls_id] = {
            "path": f"./assets/sprites/{cls_id}_sheet.png",
            "width": 640,
            "height": 160,
            "frameWidth": 160,
            "frameHeight": 160,
            "frames": ["idle", "walkL", "walkR", "attack"],
        }
    data["spriteSheets"] = sheets
    manifest_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def pack_all_action_sheets(sheets_dir: Path) -> None:
    """Pack all available 2x2 raw sheets in sheets_dir into public/assets/sprites/<class>_sheet.png."""
    sprites_dir = ASSETS_DIR / "sprites"
    sprites_dir.mkdir(parents=True, exist_ok=True)
    packed: list[str] = []
    for cls_id in CLASS_COLORS:
        candidates = [
            sheets_dir / f"{cls_id}_raw.png",
            sheets_dir / f"{cls_id}.png",
            sheets_dir / f"{cls_id}_sheet_raw.png",
            sheets_dir / f"{cls_id}_raw.jpg",
            sheets_dir / f"{cls_id}_raw.webp",
        ]
        src = next((p for p in candidates if p.exists()), None)
        if src is None:
            continue
        out_path = sprites_dir / f"{cls_id}_sheet.png"
        info = pack_action_sprite_sheet(src, out_path, class_id=cls_id)
        packed.append(cls_id)
        print(f"Packed {cls_id}_sheet.png: {info['bytes'] / 1024:.1f} KB, frames={info['frames']}")
    if packed:
        sync_manifest_sheets(packed)
        print(f"Synced manifest.json for {len(packed)} sprite sheets.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Process Cyber-Brawl Arena visual assets.")
    parser.add_argument("--sprites-1-4", type=Path, help="Path to 2x2 sprites 1-4 sheet")
    parser.add_argument("--sprites-5-8", type=Path, help="Path to 2x2 sprites 5-8 sheet")
    parser.add_argument("--sprites-5-8-key", default="green", choices=["green", "magenta"])
    parser.add_argument("--tiles-cavern", type=Path, help="Path to 3x2 cavern tiles sheet")
    parser.add_argument("--tiles-void", type=Path, help="Path to 3x2 void tiles sheet")
    parser.add_argument("--portraits-only", action="store_true")
    parser.add_argument("--skip-procedural-maps", action="store_true")
    parser.add_argument("--upgrade-hd", action="store_true", help="Upscale & optimize all assets to HD + PWA icons")
    parser.add_argument("--source-dir", type=Path, default=None, help="Optional backup source dir for --upgrade-hd")
    parser.add_argument("--pack-sheets-dir", type=Path, default=None, help="Pack 2x2 raw action sheets into 640x160 strips")
    args = parser.parse_args()

    if args.pack_sheets_dir:
        pack_all_action_sheets(args.pack_sheets_dir)
        return

    if args.upgrade_hd:
        upgrade_hd_assets(source_dir=args.source_dir)
        return

    extract_portraits_and_cavern_preview()
    if not args.portraits_only:
        if args.sprites_1_4:
            process_sprites_1_4(args.sprites_1_4)
        if args.sprites_5_8:
            process_sprites_5_8(args.sprites_5_8, key=args.sprites_5_8_key)
        if args.tiles_cavern:
            process_cavern_tiles(args.tiles_cavern)
        if args.tiles_void:
            process_void_tiles(args.tiles_void)
        if not args.skip_procedural_maps:
            generate_foundry_and_nexus(size=128)
        generate_pwa_icons()


if __name__ == "__main__":
    main()
