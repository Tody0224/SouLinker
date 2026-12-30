#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COOP_DIR="${ROOT_DIR}/tools/pokefirered-coop"
WORK_DIR="${POKEFIRERED_DIR:-/tmp/pokefirered}"
OUT_ROM="${OUT_ROM:-/tmp/firered_coop_slnet.gba}"

if ! command -v arm-none-eabi-gcc >/dev/null 2>&1; then
  echo "[build-firered-coop] Erro: arm-none-eabi-gcc não encontrado (instale gcc-arm-none-eabi)." >&2
  exit 1
fi

if [ ! -d "${WORK_DIR}/.git" ]; then
  echo "[build-firered-coop] Clonando pret/pokefirered em ${WORK_DIR}..."
  git clone --depth 1 https://github.com/pret/pokefirered.git "${WORK_DIR}"
fi

echo "[build-firered-coop] Aplicando patches SouLinker SLNET Co-op..."
git -C "${WORK_DIR}" checkout -- .
rm -f "${WORK_DIR}/include/soulinker_coop.h" "${WORK_DIR}/src/soulinker_"*.c
cp "${COOP_DIR}/include/soulinker_coop.h" "${WORK_DIR}/include/"
cp "${COOP_DIR}/src/"*.c "${WORK_DIR}/src/"
git -C "${WORK_DIR}" apply "${COOP_DIR}/pokefirered-hooks.patch"

echo "[build-firered-coop] Compilando FireRed Co-op (MODERN=1)..."
make -C "${WORK_DIR}" modern -j"$(nproc)"
cp "${WORK_DIR}/pokefirered_modern.gba" "${OUT_ROM}"
ls -lh "${OUT_ROM}"
