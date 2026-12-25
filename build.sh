#!/usr/bin/env bash
# Builds dist/index.html: one self-contained page with the Blood module inlined.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.blood/bin:$PATH"
export BLOOD_CC="${BLOOD_CC:-clang-19}" BLOOD_WASM_LD="${BLOOD_WASM_LD:-$(command -v wasm-ld-19 || command -v wasm-ld)}"
BLOOD="${BLOOD:-blood}"
mkdir -p dist build
"$BLOOD" build web --emit cdylib --target wasm32-unknown-unknown -o build/blocks.wasm
python3 - <<'PY'
import base64, pathlib
wasm = base64.b64encode(pathlib.Path("build/blocks.wasm").read_bytes()).decode()
js = pathlib.Path("web/host.js").read_text()
voice = base64.b64encode(pathlib.Path("web/voice.mp3").read_bytes()).decode()
cues = pathlib.Path("web/voice-cues.json").read_text().strip()
js = f'const VOICE = "{voice}";\nconst VOICE_CUES = {cues};\n{js}' 
page = pathlib.Path("web/page.html").read_text()
out = page.replace("/*SCRIPT*/", f'const WASM = "{wasm}";\n{js}')
pathlib.Path("dist/index.html").write_text(out)
print(f"dist/index.html  {len(out.encode()) / 1024:.0f} KB")
PY
