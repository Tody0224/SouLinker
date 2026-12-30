#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MGBA_SRC="${MGBA_SRC:-/tmp/mgba-src}"
MGBA_BUILD="${MGBA_BUILD:-/tmp/mgba-build}"
OUT_DIR="${ROOT_DIR}/public/vendor/mgba"

if ! command -v emcc >/dev/null 2>&1; then
  echo "[build-mgba-net] Erro: emcc (Emscripten) não encontrado no PATH." >&2
  exit 1
fi

if [ ! -d "${MGBA_SRC}/src/gba" ]; then
  echo "[build-mgba-net] Clonando mGBA 0.11.0 em ${MGBA_SRC}..."
  git clone --depth 1 --branch 0.11.0 https://github.com/mgba-emu/mgba.git "${MGBA_SRC}"
fi

if [ ! -f "${MGBA_BUILD}/libmgba.a" ]; then
  echo "[build-mgba-net] Compilando libmgba.a (GBA-only, single-thread)..."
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

echo "[build-mgba-net] Compilando soulinker_net.c -> mgba-net.js + mgba-net.wasm..."
emcc -O3 \
  -D_GNU_SOURCE -D_DEFAULT_SOURCE -DDISABLE_THREADING=1 -DM_CORE_GBA=1 -DENABLE_VFS -DENABLE_DIRECTORIES -DENABLE_VFS_FD -DNDEBUG \
  -I"${MGBA_SRC}/include" \
  -I"${MGBA_BUILD}/include" \
  -I"${MGBA_SRC}/src" \
  -I"${ROOT_DIR}/native/mgba-net" \
  "${ROOT_DIR}/native/mgba-net/soulinker_net.c" \
  "${MGBA_BUILD}/libmgba.a" \
  -s MODULARIZE=1 \
  -s EXPORT_ES6=1 \
  -s USE_ES6_IMPORT_META=1 \
  -s EXPORT_NAME="createMgbaNet" \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=67108864 \
  -s MAXIMUM_MEMORY=268435456 \
  -s ENVIRONMENT='web,worker' \
  -s EXPORTED_FUNCTIONS='["_malloc","_free","_sln_init","_sln_load_rom","_sln_set_keys","_sln_run_frame","_sln_get_framebuffer_ptr","_sln_get_audio_sample_rate","_sln_read_audio","_sln_get_audio_buf_ptr","_sln_export_save","_sln_get_save_buf_ptr","_sln_get_ewram_ptr","_sln_get_iwram_ptr","_sln_net_find_mailbox","_sln_net_set_link_state","_sln_net_get_local_pose_ptr","_sln_net_write_partner_pose","_sln_net_get_pkt_scratch_ptr","_sln_net_pop_tx","_sln_net_push_rx","_sln_destroy"]' \
  -s EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPU32","HEAP16"]' \
  -o "${OUT_DIR}/mgba-net.js"

ls -lh "${OUT_DIR}/mgba-net.js" "${OUT_DIR}/mgba-net.wasm"
