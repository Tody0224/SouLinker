#include "global.h"
#include "event_data.h"
#include "field_player_avatar.h"
#include "overworld.h"
#include "soulinker_coop.h"

EWRAM_DATA __attribute__((aligned(4))) struct SouLinkerMailbox gSouLinkerMailbox = {0};

static EWRAM_DATA u8 sLocalState = SLNET_STATE_OVERWORLD;
static EWRAM_DATA u16 sLocalWaitTrainerId = 0;

void SouLinker_Init(void)
{
    u32 i;
    u8 *raw = (u8 *)&gSouLinkerMailbox;
    for (i = 0; i < sizeof(gSouLinkerMailbox); i++)
        raw[i] = 0;

    gSouLinkerMailbox.magic[0] = 'S';
    gSouLinkerMailbox.magic[1] = 'L';
    gSouLinkerMailbox.magic[2] = 'N';
    gSouLinkerMailbox.magic[3] = 'E';
    gSouLinkerMailbox.magic[4] = 'T';
    gSouLinkerMailbox.magic[5] = '0';
    gSouLinkerMailbox.magic[6] = '0';
    gSouLinkerMailbox.magic[7] = '1';
    gSouLinkerMailbox.version = SLNET_VERSION;
    gSouLinkerMailbox.romCapabilities = SLNET_CAP_OVERWORLD | SLNET_CAP_TRAINER_COOP | SLNET_CAP_WILD_COOP;
    sLocalState = SLNET_STATE_OVERWORLD;
    sLocalWaitTrainerId = 0;
}

void SouLinker_OnFrame(void)
{
    gSouLinkerMailbox.frameCounter++;
}

bool8 SouLinker_IsPartnerOnline(void)
{
    return (gSouLinkerMailbox.connected != 0 && gSouLinkerMailbox.partnerOnline != 0);
}

u8 SouLinker_GetLocalSlot(void)
{
    return (gSouLinkerMailbox.localSlot & 1);
}

bool8 SouLinker_IsWildDoubleEnabled(void)
{
    return FlagGet(FLAG_SOULINKER_WILD_DOUBLES) ? TRUE : FALSE;
}

void SouLinker_SetWildDoubleEnabled(bool8 enabled, bool8 broadcast)
{
    struct SlNetSettingsPkt pkt;
    if (enabled)
        FlagSet(FLAG_SOULINKER_WILD_DOUBLES);
    else
        FlagClear(FLAG_SOULINKER_WILD_DOUBLES);

    if (broadcast && SouLinker_IsPartnerOnline())
    {
        pkt.wildDoubleEnabled = enabled ? 1 : 0;
        pkt.reserved = 0;
        SouLinker_SendPacket(SLNET_PKT_SETTINGS_SYNC, &pkt, sizeof(pkt));
    }
}

void SouLinker_SetLocalState(u8 state, u16 trainerId)
{
    sLocalState = state;
    sLocalWaitTrainerId = trainerId;
    gSouLinkerMailbox.localPose.state = state;
    gSouLinkerMailbox.localPose.trainerId = trainerId;
    gSouLinkerMailbox.localPose.seq++;
}

bool8 SouLinker_SendPacket(u8 type, const void *payload, u16 length)
{
    u16 head;
    u16 tail;
    u16 used;
    u16 freeSpace;
    u16 totalLen;
    u16 i;
    const u8 *src = (const u8 *)payload;
    u8 hdr[4];

    if (!SouLinker_IsPartnerOnline() || length > SLNET_MAX_PKT_LEN)
        return FALSE;

    head = gSouLinkerMailbox.txHead & SLNET_RING_MASK;
    tail = gSouLinkerMailbox.txTail & SLNET_RING_MASK;
    used = (head - tail) & SLNET_RING_MASK;
    freeSpace = SLNET_RING_SIZE - 1 - used;
    totalLen = 4 + length;
    if (freeSpace < totalLen)
        return FALSE;

    hdr[0] = type;
    hdr[1] = 0;
    hdr[2] = (u8)(length & 0xFF);
    hdr[3] = (u8)((length >> 8) & 0xFF);

    for (i = 0; i < 4; i++)
        gSouLinkerMailbox.txBuf[(head + i) & SLNET_RING_MASK] = hdr[i];
    for (i = 0; i < length; i++)
        gSouLinkerMailbox.txBuf[(head + 4 + i) & SLNET_RING_MASK] = src[i];

    gSouLinkerMailbox.txHead = (head + totalLen) & SLNET_RING_MASK;
    return TRUE;
}

bool8 SouLinker_PopPacket(u8 *outType, void *outPayload, u16 *outLength, u16 maxLen)
{
    u16 head;
    u16 tail;
    u16 avail;
    u16 payloadLen;
    u16 totalLen;
    u16 i;
    u8 hdr[4];
    u8 *dst = (u8 *)outPayload;

    head = gSouLinkerMailbox.rxHead & SLNET_RING_MASK;
    tail = gSouLinkerMailbox.rxTail & SLNET_RING_MASK;
    avail = (head - tail) & SLNET_RING_MASK;
    if (avail < 4)
        return FALSE;

    for (i = 0; i < 4; i++)
        hdr[i] = gSouLinkerMailbox.rxBuf[(tail + i) & SLNET_RING_MASK];

    payloadLen = (u16)(hdr[2] | ((u16)hdr[3] << 8));
    if (payloadLen > SLNET_MAX_PKT_LEN)
    {
        gSouLinkerMailbox.rxTail = head;
        return FALSE;
    }

    totalLen = 4 + payloadLen;
    if (avail < totalLen)
        return FALSE;

    if (outType != NULL)
        *outType = hdr[0];
    if (outLength != NULL)
        *outLength = payloadLen;

    for (i = 0; i < payloadLen; i++)
    {
        u8 b = gSouLinkerMailbox.rxBuf[(tail + 4 + i) & SLNET_RING_MASK];
        if (dst != NULL && i < maxLen)
            dst[i] = b;
    }

    gSouLinkerMailbox.rxTail = (tail + totalLen) & SLNET_RING_MASK;
    return TRUE;
}
