#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT_DIR/webos-build"
APP_DIR="$BUILD_DIR/app"
SERVICES_DIR="$BUILD_DIR/services"
OUT_DIR="$BUILD_DIR/out"

echo "Building ZenTV web bundle..."
cd "$ROOT_DIR"
npm run build

rm -rf "$BUILD_DIR"
mkdir -p "$APP_DIR" "$SERVICES_DIR" "$OUT_DIR"

cp -r "$ROOT_DIR/dist/"* "$APP_DIR/"
cp "$ROOT_DIR/webos/appinfo.json" "$APP_DIR/"

# Resize ZenTV brand icons to exact LG webOS required dimensions
python3 - <<'PY'
from PIL import Image
from pathlib import Path

root = Path(".")
app_dir = root / "webos-build" / "app"

icon_src = Image.open(root / "public/brand/zentv-icon.png").convert("RGBA")
for size, name in [(80, "icon.png"), (130, "largeIcon.png")]:
    canvas = Image.new("RGBA", (size, size), (28, 26, 23, 255))
    pad = int(size * 0.12)
    fg = icon_src.copy()
    fg.thumbnail((size - pad * 2, size - pad * 2), Image.LANCZOS)
    canvas.paste(fg, ((size - fg.width) // 2, (size - fg.height) // 2), fg)
    canvas.save(app_dir / name, "PNG")

splash_bg = Image.new("RGBA", (1920, 1080), (19, 18, 16, 255))
logo = Image.open(root / "public/brand/zentv-logo.png").convert("RGBA")
logo.thumbnail((680, 320), Image.LANCZOS)
splash_bg.paste(logo, ((1920 - logo.width) // 2, (1080 - logo.height) // 2), logo)
splash_bg.convert("RGB").save(app_dir / "splashBackground.png", "PNG")
PY

cp -r "$ROOT_DIR/webos/services/com.zentv.webos.service" "$SERVICES_DIR/"

echo "Packaging LG webOS .ipk..."
npx --yes -p @webos-tools/cli ares-package \
  --no-minify \
  "$APP_DIR" \
  "$SERVICES_DIR/com.zentv.webos.service" \
  --outdir "$OUT_DIR"

ls -lh "$OUT_DIR"/*.ipk
