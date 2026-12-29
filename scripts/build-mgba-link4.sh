#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MGBA_SRC="${MGBA_SRC:-/tmp/mgba-src}"
MGBA_BUILD="${MGBA_BUILD:-/tmp/mgba-build}"
OUT_DIR="${ROOT_DIR}/public/vendor/mgba"

if ! command -v emcc >/dev/null 2>&1; then
  echo "[build-mgba-link4] Erro: emcc (Emscripten) não encontrado no PATH." >&2
  exit 1
fi

if [ ! -d "${MGBA_SRC}/src/gba/sio" ]; then
  echo "[build-mgba-link4] Clonando mGBA 0.11.0 em ${MGBA_SRC}..."
  git clone --depth 1 --branch 0.11.0 https://github.com/mgba-emu/mgba.git "${MGBA_SRC}"
fi

if [ ! -f "${MGBA_BUILD}/libmgba.a" ]; then
  echo "[build-mgba-link4] Compilando libmgba.a (GBA-only, single-thread)..."
  mkdir -p "${MGBA_BUILD}"
  emcmake cmake -S "${MGBA_SRC}" -B "${MGBA_BUILD}" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DHAVE_PTHREAD=FALSE \
    -DHAVE_CRC32=OFF \
    -DHAVE_POPCOUNT32=OFF \
    -DHAVE_SNPRINTF_L=OFF \
    -DCMAKE_C_FLAGS="-O3 -D_GNU_SOURCE -D_DEFAULT_SOURCE -DDISABLE_THREADING=1 -DNDEBUG -Wno-unused-function -Wno-unused-parameter" \
    -DM_CORE_GBA=ON -DM_CORE_GB=OFF \
    -DBUILD_STATIC=ON -DBUILD_SHARED=OFF \
    -DBUILD_QT=OFF -DBUILD_SDL=OFF -DBUILD_GL=OFF -DBUILD_GLES2=OFF -DBUILD_GLES3=OFF \
    -DENABLE_DEBUGGERS=OFF -DENABLE_GDB_STUB=OFF -DENABLE_SCRIPTING=OFF \
    -DDISABLE_DEPS=ON -DUSE_ZLIB=OFF -DUSE_PNG=OFF -DUSE_SQLITE3=OFF -DUSE_ELF=OFF \
    -DUSE_FFMPEG=OFF -DUSE_LIBZIP=OFF -DUSE_MINIZIP=OFF -DUSE_LZMA=OFF -DUSE_LUA=OFF \
    -DUSE_JSON_C=OFF -DUSE_FREETYPE=OFF -DUSE_DISCORD_RPC=OFF -DUSE_EDITLINE=OFF \
    -DBUILD_LTO=OFF
  ninja -C "${MGBA_BUILD}" -j"$(nproc)" mgba
fi

mkdir -p "${OUT_DIR}"

echo "[build-mgba-link4] Compilando soulinker_link4.c -> mgba-link4.js + mgba-link4.wasm..."
emcc -O3 \
  -D_GNU_SOURCE -D_DEFAULT_SOURCE -DDISABLE_THREADING=1 -DM_CORE_GBA=1 -DENABLE_VFS -DENABLE_DIRECTORIES -DENABLE_VFS_FD -DNDEBUG \
  -I"${MGBA_SRC}/include" \
  -I"${MGBA_BUILD}/include" \
  -I"${MGBA_SRC}/src" \
  "${ROOT_DIR}/native/mgba-link4/soulinker_link4.c" \
  "${MGBA_BUILD}/libmgba.a" \
  -s MODULARIZE=1 \
  -s EXPORT_ES6=1 \
  -s USE_ES6_IMPORT_META=1 \
  -s EXPORT_NAME="createMgbaLink4" \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=67108864 \
  -s MAXIMUM_MEMORY=536870912 \
  -s ENVIRONMENT='web,worker' \
  -s EXPORTED_FUNCTIONS='["_malloc","_free","_sl4_init","_sl4_load_slot","_sl4_set_keys","_sl4_run_frame","_sl4_get_framebuffer_ptr","_sl4_get_audio_sample_rate","_sl4_read_audio","_sl4_get_audio_buf_ptr","_sl4_export_save","_sl4_get_save_buf_ptr","_sl4_get_ewram_ptr","_sl4_get_iwram_ptr","_sl4_get_attached_count","_sl4_get_assigned_id","_sl4_detach_slot","_sl4_destroy"]' \
  -s EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPU32","HEAP16"]' \
  -o "${OUT_DIR}/mgba-link4.js"

ls -lh "${OUT_DIR}/mgba-link4.js" "${OUT_DIR}/mgba-link4.wasm"
