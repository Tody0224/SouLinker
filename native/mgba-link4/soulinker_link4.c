/*
 * SouLinker 4-Core GBA Link Cable WebAssembly Runtime (built on mGBA 0.11.0).
 *
 * Runs 1..4 Game Boy Advance cores linked locally via mGBA 0.11.0's rewritten
 * GBASIOLockstepCoordinator inside a single-threaded Emscripten module:
 *  - Zero pthreads / zero deadlocks (cooperative sleep/wake via mLockstepUser)
 *  - Isolated 240x160 RGBA8888 framebuffer per player slot (zero-copy ImageData)
 *  - Isolated stereo PCM audio buffer per player slot (for per-guest WebRTC audio)
 *  - Live per-slot .sav export (SRAM / Flash 64K / Flash 128K / EEPROM)
 *  - Direct EWRAM/IWRAM pointers for zero-scan Soul Link RAM monitoring
 *  - Clean runtime guest detach without crashing remaining players
 */

#include <stdint.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define SL4_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SL4_EXPORT
#endif

#include <mgba/core/core.h>
#include <mgba/core/config.h>
#include <mgba/core/lockstep.h>
#include <mgba/gba/core.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/savedata.h>
#include <mgba/internal/gba/sio.h>
#include <mgba/internal/gba/sio/lockstep.h>
#include <mgba-util/audio-buffer.h>
#include <mgba-util/vfs.h>

#define SL4_MAX_SLOTS 4
#define SL4_WIDTH 240
#define SL4_HEIGHT 160
#define SL4_PIXELS (SL4_WIDTH * SL4_HEIGHT)
#define SL4_AUDIO_MAX_FRAMES 2048

struct Sl4LockstepUser {
	struct mLockstepUser d;
	int slotIndex;
};

struct Sl4Slot {
	bool active;
	bool loaded;
	bool asleep;
	int assignedId;
	struct mCore* core;
	struct GBASIOLockstepDriver sioDriver;
	struct Sl4LockstepUser user;
	bool driverAttached;
	struct VFile* romVf;
	struct VFile* saveVf;
	uint32_t fb[SL4_PIXELS];
	int16_t audioOut[SL4_AUDIO_MAX_FRAMES * 2];
	uint8_t* saveExportBuf;
	uint32_t saveExportSize;
};

static struct GBASIOLockstepCoordinator g_coord;
static bool g_coordInit = false;
static int g_playerCount = 0;
static uint32_t g_frameCount = 0;
static struct Sl4Slot g_slots[SL4_MAX_SLOTS];

static void _sl4UserSleep(struct mLockstepUser* base) {
	struct Sl4LockstepUser* u = (struct Sl4LockstepUser*) base;
	if (u->slotIndex >= 0 && u->slotIndex < SL4_MAX_SLOTS) {
		g_slots[u->slotIndex].asleep = true;
	}
}

static void _sl4UserWake(struct mLockstepUser* base) {
	struct Sl4LockstepUser* u = (struct Sl4LockstepUser*) base;
	if (u->slotIndex >= 0 && u->slotIndex < SL4_MAX_SLOTS) {
		g_slots[u->slotIndex].asleep = false;
	}
}

static int _sl4UserRequestedId(struct mLockstepUser* base) {
	struct Sl4LockstepUser* u = (struct Sl4LockstepUser*) base;
	return u->slotIndex;
}

static void _sl4UserPlayerIdChanged(struct mLockstepUser* base, int id) {
	struct Sl4LockstepUser* u = (struct Sl4LockstepUser*) base;
	if (u->slotIndex >= 0 && u->slotIndex < SL4_MAX_SLOTS) {
		g_slots[u->slotIndex].assignedId = id;
	}
}

static void _sl4FreeSlot(int i) {
	if (i < 0 || i >= SL4_MAX_SLOTS) return;
	struct Sl4Slot* s = &g_slots[i];

	if (s->core) {
		struct GBA* gba = (struct GBA*) s->core->board;
		if (s->driverAttached && gba) {
			GBASIOSetDriver(&gba->sio, NULL);
			if (g_coordInit && s->sioDriver.coordinator == &g_coord) {
				GBASIOLockstepCoordinatorDetach(&g_coord, &s->sioDriver);
			}
			s->driverAttached = false;
		}
		mCoreConfigDeinit(&s->core->config);
		s->core->deinit(s->core);
		s->core = NULL;
	}
	/* Note: mCore takes ownership of romVf/saveVf once loaded, so only close if load failed before ownership transfer */
	s->romVf = NULL;
	s->saveVf = NULL;

	if (s->saveExportBuf) {
		free(s->saveExportBuf);
		s->saveExportBuf = NULL;
	}
	s->saveExportSize = 0;
	s->active = false;
	s->loaded = false;
	s->asleep = false;
	s->assignedId = -1;
}

SL4_EXPORT void sl4_destroy(void) {
	for (int i = SL4_MAX_SLOTS - 1; i >= 0; --i) {
		_sl4FreeSlot(i);
	}
	if (g_coordInit) {
		GBASIOLockstepCoordinatorDeinit(&g_coord);
		g_coordInit = false;
	}
	g_playerCount = 0;
	g_frameCount = 0;
}

#include <mgba/core/log.h>

static void _sl4SilentLog(struct mLogger* logger, int category, enum mLogLevel level, const char* format, va_list args) {
	(void) logger;
	(void) category;
	(void) level;
	(void) format;
	(void) args;
}

static struct mLogger g_silentLogger = {
	.log = _sl4SilentLog,
	.filter = NULL,
};

SL4_EXPORT int sl4_init(int playerCount) {
	if (playerCount < 1 || playerCount > SL4_MAX_SLOTS) {
		return 0;
	}
	mLogSetDefaultLogger(&g_silentLogger);
	sl4_destroy();
	memset(g_slots, 0, sizeof(g_slots));
	GBASIOLockstepCoordinatorInit(&g_coord);
	g_coordInit = true;
	g_playerCount = playerCount;
	g_frameCount = 0;
	return 1;
}

SL4_EXPORT int sl4_load_slot(int slotIdx, const uint8_t* romPtr, uint32_t romLen, const uint8_t* savPtr, uint32_t savLen) {
	if (!g_coordInit || slotIdx < 0 || slotIdx >= g_playerCount || !romPtr || romLen < 0x100) {
		return 0;
	}

	_sl4FreeSlot(slotIdx);
	struct Sl4Slot* s = &g_slots[slotIdx];
	memset(s->fb, 0, sizeof(s->fb));

	struct mCore* core = GBACoreCreate();
	if (!core) {
		return 0;
	}
	if (!core->init(core)) {
		core->deinit(core);
		return 0;
	}

	mCoreInitConfig(core, NULL);
	mCoreConfigSetDefaultIntValue(&core->config, "useBios", 0);
	mCoreConfigSetDefaultIntValue(&core->config, "skipBios", 1);
	mCoreConfigSetDefaultIntValue(&core->config, "volume", 0x100);
	mCoreConfigSetDefaultIntValue(&core->config, "audioBuffers", SL4_AUDIO_MAX_FRAMES);
	mCoreConfigSetDefaultValue(&core->config, "idleOptimization", "remove");
	mCoreLoadForeignConfig(core, &core->config);

	core->setVideoBuffer(core, (mColor*) s->fb, SL4_WIDTH);
	core->setAudioBufferSize(core, SL4_AUDIO_MAX_FRAMES);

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

	struct VFile* saveVf = NULL;
	if (savPtr && savLen > 0) {
		saveVf = VFileMemChunk(savPtr, savLen);
	} else {
		saveVf = VFileMemChunk(NULL, 0);
	}
	if (saveVf) {
		if (!core->loadSave(core, saveVf)) {
			saveVf->close(saveVf);
			saveVf = NULL;
		}
	}

	s->core = core;
	s->romVf = romVf;
	s->saveVf = saveVf;
	s->asleep = false;
	s->assignedId = slotIdx;

	s->user.slotIndex = slotIdx;
	s->user.d.sleep = _sl4UserSleep;
	s->user.d.wake = _sl4UserWake;
	s->user.d.requestedId = _sl4UserRequestedId;
	s->user.d.playerIdChanged = _sl4UserPlayerIdChanged;

	GBASIOLockstepDriverCreate(&s->sioDriver, &s->user.d);
	GBASIOLockstepCoordinatorAttach(&g_coord, &s->sioDriver);

	struct GBA* gba = (struct GBA*) core->board;
	GBASIOSetDriver(&gba->sio, &s->sioDriver.d);
	s->driverAttached = true;

	core->reset(core);

	s->active = true;
	s->loaded = true;
	return 1;
}

SL4_EXPORT void sl4_set_keys(int slotIdx, uint32_t keymask) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS) return;
	struct Sl4Slot* s = &g_slots[slotIdx];
	if (!s->active || !s->core) return;
	s->core->setKeys(s->core, keymask & 0x3FFu);
}

SL4_EXPORT int sl4_run_frame(void) {
	if (!g_coordInit || g_playerCount <= 0) return -1;

	uint32_t target[SL4_MAX_SLOTS];
	int activeCount = 0;
	for (int i = 0; i < g_playerCount; ++i) {
		if (g_slots[i].active && g_slots[i].core) {
			target[i] = g_slots[i].core->frameCounter(g_slots[i].core) + 1;
			activeCount++;
		} else {
			target[i] = 0;
		}
	}
	if (activeCount == 0) return -1;

	const int MAX_ITERS = 32000;
	int assistPasses = 0;
	const int MAX_ASSIST_PASSES = 64;

	for (int iter = 0; iter < MAX_ITERS; ++iter) {
		bool allDone = true;
		bool steppedUnfinished = false;

		for (int i = 0; i < g_playerCount; ++i) {
			struct Sl4Slot* s = &g_slots[i];
			if (!s->active || !s->core) continue;
			uint32_t fc = s->core->frameCounter(s->core);
			if (fc < target[i]) {
				allDone = false;
				if (!s->asleep) {
					s->core->runLoop(s->core);
					steppedUnfinished = true;
				}
			}
		}

		if (allDone) {
			if (!g_coord.waiting && !g_coord.transferActive) {
				break;
			}
			if (assistPasses >= MAX_ASSIST_PASSES) {
				break;
			}
			bool steppedAssist = false;
			for (int i = 0; i < g_playerCount; ++i) {
				struct Sl4Slot* s = &g_slots[i];
				if (!s->active || !s->core || s->asleep) continue;
				s->core->runLoop(s->core);
				steppedAssist = true;
			}
			assistPasses++;
			if (!steppedAssist) break;
		} else if (!steppedUnfinished) {
			/* Remaining unfinished cores are sleeping on lockstep; step awake peers to wake them */
			bool steppedPeer = false;
			for (int i = 0; i < g_playerCount; ++i) {
				struct Sl4Slot* s = &g_slots[i];
				if (!s->active || !s->core || s->asleep) continue;
				uint32_t fc = s->core->frameCounter(s->core);
				if (fc < target[i] + 2) {
					s->core->runLoop(s->core);
					steppedPeer = true;
				}
			}
			if (!steppedPeer) break;
		}
	}

	/* Ensure opaque alpha channel (0xFF000000) for direct HTML5 Canvas ImageData */
	for (int i = 0; i < g_playerCount; ++i) {
		struct Sl4Slot* s = &g_slots[i];
		if (!s->active) continue;
		uint32_t* px = s->fb;
		for (int p = 0; p < SL4_PIXELS; ++p) {
			px[p] |= 0xFF000000u;
		}
	}

	return (int) (++g_frameCount);
}

SL4_EXPORT uint32_t sl4_get_framebuffer_ptr(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active) return 0;
	return (uint32_t) (uintptr_t) g_slots[slotIdx].fb;
}

SL4_EXPORT uint32_t sl4_get_audio_sample_rate(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active || !g_slots[slotIdx].core) {
		return 32768;
	}
	return g_slots[slotIdx].core->audioSampleRate(g_slots[slotIdx].core);
}

SL4_EXPORT uint32_t sl4_read_audio(int slotIdx, uint32_t maxFrames) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active || !g_slots[slotIdx].core) {
		return 0;
	}
	struct Sl4Slot* s = &g_slots[slotIdx];
	struct mAudioBuffer* ab = s->core->getAudioBuffer(s->core);
	if (!ab) return 0;
	size_t want = maxFrames;
	if (want > SL4_AUDIO_MAX_FRAMES) want = SL4_AUDIO_MAX_FRAMES;
	size_t avail = mAudioBufferAvailable(ab);
	if (avail == 0) return 0;
	if (want > avail) want = avail;
	return (uint32_t) mAudioBufferRead(ab, s->audioOut, want);
}

SL4_EXPORT uint32_t sl4_get_audio_buf_ptr(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active) return 0;
	return (uint32_t) (uintptr_t) g_slots[slotIdx].audioOut;
}

SL4_EXPORT uint32_t sl4_export_save(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active || !g_slots[slotIdx].core) {
		return 0;
	}
	struct Sl4Slot* s = &g_slots[slotIdx];
	struct GBA* gba = (struct GBA*) s->core->board;
	if (!gba) return 0;

	size_t sz = GBASavedataSize(&gba->memory.savedata);
	if (sz == 0 || !gba->memory.savedata.data) {
		return 0;
	}

	if (s->saveExportSize < sz || !s->saveExportBuf) {
		uint8_t* next = (uint8_t*) realloc(s->saveExportBuf, sz);
		if (!next) return 0;
		s->saveExportBuf = next;
	}
	memcpy(s->saveExportBuf, gba->memory.savedata.data, sz);
	s->saveExportSize = (uint32_t) sz;
	return (uint32_t) sz;
}

SL4_EXPORT uint32_t sl4_get_save_buf_ptr(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].saveExportBuf) return 0;
	return (uint32_t) (uintptr_t) g_slots[slotIdx].saveExportBuf;
}

SL4_EXPORT uint32_t sl4_get_ewram_ptr(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active || !g_slots[slotIdx].core) return 0;
	struct GBA* gba = (struct GBA*) g_slots[slotIdx].core->board;
	return gba && gba->memory.wram ? (uint32_t) (uintptr_t) gba->memory.wram : 0;
}

SL4_EXPORT uint32_t sl4_get_iwram_ptr(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active || !g_slots[slotIdx].core) return 0;
	struct GBA* gba = (struct GBA*) g_slots[slotIdx].core->board;
	return gba && gba->memory.iwram ? (uint32_t) (uintptr_t) gba->memory.iwram : 0;
}

SL4_EXPORT int sl4_get_attached_count(void) {
	if (!g_coordInit) return 0;
	return (int) GBASIOLockstepCoordinatorAttached(&g_coord);
}

SL4_EXPORT int sl4_get_assigned_id(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active) return -1;
	return g_slots[slotIdx].assignedId;
}

SL4_EXPORT int sl4_detach_slot(int slotIdx) {
	if (slotIdx < 0 || slotIdx >= SL4_MAX_SLOTS || !g_slots[slotIdx].active) return 0;
	_sl4FreeSlot(slotIdx);
	return 1;
}
