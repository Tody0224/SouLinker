/*
 * SouLinker Single-Core GBA WebAssembly Runtime with Asynchronous Virtual Network Mailbox (SLNET v1).
 *
 * Built on mGBA 0.11.0 (single-threaded, zero pthreads, zero SIO lockstep):
 *  - Runs ONLY 1 GBA core per browser at locked 60 FPS
 *  - Exposes zero-copy EWRAM/IWRAM pointers for Soul Link monitoring
 *  - Auto-discovers the ROM's gSouLinkerMailbox ("SLNET001") in 256 KB EWRAM
 *  - Atomically polls ROM TX packets and pushes partner RX packets + overworld poses
 *    without ever stalling CPU execution or audio
 */

#include <stdint.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define SLN_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SLN_EXPORT
#endif

#include <mgba/core/core.h>
#include <mgba/core/config.h>
#include <mgba/core/log.h>
#include <mgba/gba/core.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/savedata.h>
#include <mgba-util/audio-buffer.h>
#include <mgba-util/vfs.h>

#include "slnet_protocol.h"

#define SLN_WIDTH 240
#define SLN_HEIGHT 160
#define SLN_PIXELS (SLN_WIDTH * SLN_HEIGHT)
#define SLN_AUDIO_MAX_FRAMES 2048
#define SLN_EWRAM_SIZE (256 * 1024)

static struct mCore* g_core = NULL;
static uint32_t g_fb[SLN_PIXELS];
static int16_t g_audioOut[SLN_AUDIO_MAX_FRAMES * 2];
static uint8_t* g_saveExportBuf = NULL;
static uint32_t g_saveExportSize = 0;
static uint32_t g_frameCount = 0;
static int32_t g_mailboxOffset = -1;
static uint8_t g_pktScratch[SLNET_MAX_PKT_LEN + sizeof(struct SlNetPacketHeader)];

static void _slnSilentLog(struct mLogger* logger, int category, enum mLogLevel level, const char* format, va_list args) {
	(void) logger;
	(void) category;
	(void) level;
	(void) format;
	(void) args;
}

static struct mLogger g_slnSilentLogger = {
	.log = _slnSilentLog,
	.filter = NULL,
};

static uint8_t* _slnEwramBytes(void) {
	if (!g_core || !g_core->board) return NULL;
	struct GBA* gba = (struct GBA*) g_core->board;
	return (uint8_t*) gba->memory.wram;
}

static struct SouLinkerMailbox* _slnGetMailbox(void) {
	uint8_t* ewram = _slnEwramBytes();
	if (!ewram) return NULL;
	if (g_mailboxOffset >= 0 && (size_t) g_mailboxOffset + sizeof(struct SouLinkerMailbox) <= SLN_EWRAM_SIZE) {
		struct SouLinkerMailbox* mb = (struct SouLinkerMailbox*) (ewram + g_mailboxOffset);
		if (memcmp(mb->magic, SLNET_MAGIC_STR, SLNET_MAGIC_LEN) == 0 && mb->version == SLNET_VERSION) {
			return mb;
		}
		g_mailboxOffset = -1;
	}
	return NULL;
}

SLN_EXPORT void sln_destroy(void) {
	if (g_core) {
		mCoreConfigDeinit(&g_core->config);
		g_core->deinit(g_core);
		g_core = NULL;
	}
	if (g_saveExportBuf) {
		free(g_saveExportBuf);
		g_saveExportBuf = NULL;
	}
	g_saveExportSize = 0;
	g_frameCount = 0;
	g_mailboxOffset = -1;
}

SLN_EXPORT int sln_init(void) {
	mLogSetDefaultLogger(&g_slnSilentLogger);
	sln_destroy();
	memset(g_fb, 0, sizeof(g_fb));
	return 1;
}

SLN_EXPORT int sln_load_rom(const uint8_t* romPtr, uint32_t romLen, const uint8_t* savPtr, uint32_t savLen) {
	if (!romPtr || romLen < 0x100) {
		return 0;
	}

	sln_destroy();
	mLogSetDefaultLogger(&g_slnSilentLogger);
	memset(g_fb, 0, sizeof(g_fb));

	struct mCore* core = GBACoreCreate();
	if (!core) return 0;
	if (!core->init(core)) {
		core->deinit(core);
		return 0;
	}

	mCoreInitConfig(core, NULL);
	mCoreConfigSetDefaultIntValue(&core->config, "useBios", 0);
	mCoreConfigSetDefaultIntValue(&core->config, "skipBios", 1);
	mCoreConfigSetDefaultIntValue(&core->config, "volume", 0x100);
	mCoreConfigSetDefaultIntValue(&core->config, "audioBuffers", SLN_AUDIO_MAX_FRAMES);
	mCoreConfigSetDefaultValue(&core->config, "idleOptimization", "remove");
	mCoreLoadForeignConfig(core, &core->config);

	core->setVideoBuffer(core, (mColor*) g_fb, SLN_WIDTH);
	core->setAudioBufferSize(core, SLN_AUDIO_MAX_FRAMES);

	struct VFile* romVf = VFileMemChunk(romPtr, romLen);
	if (!romVf) {
		mCoreConfigDeinit(&core->config);
		core->deinit(core);
		return 0;
	}
	if (!core->loadROM(core, romVf)) {
		romVf->close(romVf);
		mCoreConfigDeinit(&core->config);
		core->deinit(core);
		return 0;
	}

	struct VFile* saveVf = (savPtr && savLen > 0)
		? VFileMemChunk(savPtr, savLen)
		: VFileMemChunk(NULL, 0);
	if (saveVf) {
		if (!core->loadSave(core, saveVf)) {
			saveVf->close(saveVf);
		}
	}

	core->reset(core);
	g_core = core;
	g_frameCount = 0;
	g_mailboxOffset = -1;
	return 1;
}

SLN_EXPORT void sln_set_keys(uint32_t keymask) {
	if (!g_core) return;
	g_core->setKeys(g_core, keymask & 0x3FFu);
}

SLN_EXPORT int sln_run_frame(void) {
	if (!g_core) return -1;
	g_core->runFrame(g_core);
	for (int p = 0; p < SLN_PIXELS; ++p) {
		g_fb[p] |= 0xFF000000u;
	}
	return (int) (++g_frameCount);
}

SLN_EXPORT uint32_t sln_get_framebuffer_ptr(void) {
	return g_core ? (uint32_t) (uintptr_t) g_fb : 0;
}

SLN_EXPORT uint32_t sln_get_audio_sample_rate(void) {
	if (!g_core) return 32768;
	return g_core->audioSampleRate(g_core);
}

SLN_EXPORT uint32_t sln_read_audio(uint32_t maxFrames) {
	if (!g_core) return 0;
	struct mAudioBuffer* ab = g_core->getAudioBuffer(g_core);
	if (!ab) return 0;
	size_t want = maxFrames;
	if (want > SLN_AUDIO_MAX_FRAMES) want = SLN_AUDIO_MAX_FRAMES;
	size_t avail = mAudioBufferAvailable(ab);
	if (avail == 0) return 0;
	if (want > avail) want = avail;
	return (uint32_t) mAudioBufferRead(ab, g_audioOut, want);
}

SLN_EXPORT uint32_t sln_get_audio_buf_ptr(void) {
	return g_core ? (uint32_t) (uintptr_t) g_audioOut : 0;
}

SLN_EXPORT uint32_t sln_export_save(void) {
	if (!g_core || !g_core->board) return 0;
	struct GBA* gba = (struct GBA*) g_core->board;
	size_t sz = GBASavedataSize(&gba->memory.savedata);
	if (sz == 0 || !gba->memory.savedata.data) return 0;
	if (g_saveExportSize < sz || !g_saveExportBuf) {
		uint8_t* next = (uint8_t*) realloc(g_saveExportBuf, sz);
		if (!next) return 0;
		g_saveExportBuf = next;
	}
	memcpy(g_saveExportBuf, gba->memory.savedata.data, sz);
	g_saveExportSize = (uint32_t) sz;
	return (uint32_t) sz;
}

SLN_EXPORT uint32_t sln_get_save_buf_ptr(void) {
	return g_saveExportBuf ? (uint32_t) (uintptr_t) g_saveExportBuf : 0;
}

SLN_EXPORT uint32_t sln_get_ewram_ptr(void) {
	uint8_t* ewram = _slnEwramBytes();
	return ewram ? (uint32_t) (uintptr_t) ewram : 0;
}

SLN_EXPORT uint32_t sln_get_iwram_ptr(void) {
	if (!g_core || !g_core->board) return 0;
	struct GBA* gba = (struct GBA*) g_core->board;
	return gba->memory.iwram ? (uint32_t) (uintptr_t) gba->memory.iwram : 0;
}

/* ==========================================================================
 * SLNET v1 Asynchronous Virtual Network Mailbox API
 * ========================================================================== */

SLN_EXPORT int32_t sln_net_find_mailbox(void) {
	struct SouLinkerMailbox* cached = _slnGetMailbox();
	if (cached) return g_mailboxOffset;

	uint8_t* ewram = _slnEwramBytes();
	if (!ewram) return -1;

	const size_t limit = SLN_EWRAM_SIZE - sizeof(struct SouLinkerMailbox);
	for (size_t off = 0; off <= limit; off += 4) {
		if (ewram[off] == 'S' && memcmp(ewram + off, SLNET_MAGIC_STR, SLNET_MAGIC_LEN) == 0) {
			struct SouLinkerMailbox* mb = (struct SouLinkerMailbox*) (ewram + off);
			if (mb->version == SLNET_VERSION) {
				g_mailboxOffset = (int32_t) off;
				return g_mailboxOffset;
			}
		}
	}
	return -1;
}

SLN_EXPORT int sln_net_set_link_state(uint8_t connected, uint8_t localSlot, uint8_t partnerOnline, uint16_t rttMs, uint16_t flags) {
	struct SouLinkerMailbox* mb = _slnGetMailbox();
	if (!mb) return 0;
	mb->connected = connected ? 1 : 0;
	mb->localSlot = localSlot;
	mb->partnerOnline = partnerOnline ? 1 : 0;
	mb->partnerCount = partnerOnline ? 1 : 0;
	mb->rttMs = rttMs;
	mb->flags = flags;
	return 1;
}

SLN_EXPORT uint32_t sln_net_get_local_pose_ptr(void) {
	struct SouLinkerMailbox* mb = _slnGetMailbox();
	return mb ? (uint32_t) (uintptr_t) &mb->localPose : 0;
}

SLN_EXPORT int sln_net_write_partner_pose(const uint8_t* poseBytes, uint32_t len) {
	struct SouLinkerMailbox* mb = _slnGetMailbox();
	if (!mb || !poseBytes || len != sizeof(struct SlNetPose)) return 0;
	memcpy(&mb->partnerPose, poseBytes, sizeof(struct SlNetPose));
	return 1;
}

SLN_EXPORT uint32_t sln_net_get_pkt_scratch_ptr(void) {
	return (uint32_t) (uintptr_t) g_pktScratch;
}

/* Pops one framed packet [type, flags, len_lo, len_hi, payload...] from TX ring into g_pktScratch.
 * Returns total bytes popped (4 + payloadLen), or 0 if empty. */
SLN_EXPORT uint32_t sln_net_pop_tx(void) {
	struct SouLinkerMailbox* mb = _slnGetMailbox();
	if (!mb) return 0;

	uint16_t head = mb->txHead & SLNET_RING_MASK;
	uint16_t tail = mb->txTail & SLNET_RING_MASK;
	uint16_t avail = (uint16_t) ((head - tail) & SLNET_RING_MASK);
	if (avail < sizeof(struct SlNetPacketHeader)) {
		return 0;
	}

	uint8_t hdrBytes[sizeof(struct SlNetPacketHeader)];
	for (uint32_t i = 0; i < sizeof(struct SlNetPacketHeader); ++i) {
		hdrBytes[i] = mb->txBuf[(tail + i) & SLNET_RING_MASK];
	}
	uint16_t payloadLen = (uint16_t) (hdrBytes[2] | ((uint16_t) hdrBytes[3] << 8));
	if (payloadLen > SLNET_MAX_PKT_LEN) {
		/* Corrupted header: resync ring */
		mb->txTail = head;
		return 0;
	}
	uint32_t totalLen = (uint32_t) sizeof(struct SlNetPacketHeader) + payloadLen;
	if (avail < totalLen) {
		return 0;
	}

	for (uint32_t i = 0; i < totalLen; ++i) {
		g_pktScratch[i] = mb->txBuf[(tail + i) & SLNET_RING_MASK];
	}
	mb->txTail = (uint16_t) ((tail + totalLen) & SLNET_RING_MASK);
	return totalLen;
}

/* Pushes one framed packet [type, flags, len_lo, len_hi, payload...] into RX ring for the ROM.
 * Returns 1 on success, 0 if full or invalid. */
SLN_EXPORT int sln_net_push_rx(const uint8_t* framedBytes, uint32_t totalLen) {
	struct SouLinkerMailbox* mb = _slnGetMailbox();
	if (!mb || !framedBytes || totalLen < sizeof(struct SlNetPacketHeader)) return 0;
	if (totalLen > SLNET_MAX_PKT_LEN + sizeof(struct SlNetPacketHeader)) return 0;

	uint16_t head = mb->rxHead & SLNET_RING_MASK;
	uint16_t tail = mb->rxTail & SLNET_RING_MASK;
	uint16_t used = (uint16_t) ((head - tail) & SLNET_RING_MASK);
	uint16_t freeSpace = (uint16_t) (SLNET_RING_SIZE - 1 - used);
	if (freeSpace < totalLen) {
		return 0;
	}

	for (uint32_t i = 0; i < totalLen; ++i) {
		mb->rxBuf[(head + i) & SLNET_RING_MASK] = framedBytes[i];
	}
	mb->rxHead = (uint16_t) ((head + totalLen) & SLNET_RING_MASK);
	return 1;
}
