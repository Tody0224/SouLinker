#ifndef GUARD_SOULINKER_COOP_H
#define GUARD_SOULINKER_COOP_H

#include "global.h"

#define SLNET_MAGIC_STR   "SLNET001"
#define SLNET_MAGIC_LEN   8
#define SLNET_VERSION     1
#define SLNET_RING_SIZE   1024
#define SLNET_RING_MASK   (SLNET_RING_SIZE - 1)
#define SLNET_MAX_PKT_LEN 512

#define SLNET_FLAG_WILD_DOUBLE    (1u << 0)
#define SLNET_FLAG_SHARE_TRAINER  (1u << 1)
#define SLNET_FLAG_AUTO_2ND_MON   (1u << 2)

#define SLNET_CAP_OVERWORLD       (1u << 0)
#define SLNET_CAP_TRAINER_COOP    (1u << 1)
#define SLNET_CAP_WILD_COOP       (1u << 2)

#define SLNET_STATE_OVERWORLD       0
#define SLNET_STATE_WAITING_TRAINER 1
#define SLNET_STATE_IN_BATTLE       2
#define SLNET_STATE_WAITING_WILD    3

#define SLNET_AVATAR_WALK 0
#define SLNET_AVATAR_RUN  1
#define SLNET_AVATAR_BIKE 2
#define SLNET_AVATAR_SURF 3

#define SLNET_PKT_BATTLE_WAIT_OPEN 0x10
#define SLNET_PKT_BATTLE_JOIN      0x11
#define SLNET_PKT_BATTLE_CANCEL    0x12
#define SLNET_PKT_BATTLE_ACTION    0x20
#define SLNET_PKT_BATTLE_SWITCH_IN 0x21
#define SLNET_PKT_BATTLE_END       0x22
#define SLNET_PKT_FLAG_SYNC        0x30
#define SLNET_PKT_SETTINGS_SYNC    0x31

#define LOCALID_SOULINKER_PARTNER  0xFD
#define FLAG_SOULINKER_WILD_DOUBLES FLAG_0x8FE

#define SLNET_BATTLE_KIND_TRAINER  0
#define SLNET_BATTLE_KIND_WILD     1

struct __attribute__((packed)) SlNetPose
{
    u8  mapGroup;
    u8  mapNum;
    s16 x;
    s16 y;
    u8  facing;
    u8  avatarMode;
    u8  gender;
    u8  state;
    u16 trainerId;
    u16 seq;
    u16 flags;
};

struct __attribute__((packed)) SlNetPacketHeader
{
    u8  type;
    u8  flags;
    u16 length;
};

struct __attribute__((packed)) SouLinkerMailbox
{
    /* 0x000..0x01F: 32-byte header */
    u8  magic[SLNET_MAGIC_LEN];
    u16 version;
    u8  connected;
    u8  localSlot;
    u8  partnerOnline;
    u8  partnerCount;
    u16 rttMs;
    u16 flags;
    u16 romCapabilities;
    u32 frameCounter;
    u16 txHead;
    u16 txTail;
    u16 rxHead;
    u16 rxTail;

    /* 0x020..0x02F: 16-byte local pose (ROM -> Emulator) */
    struct SlNetPose localPose;

    /* 0x030..0x03F: 16-byte partner pose (Emulator -> ROM) */
    struct SlNetPose partnerPose;

    /* 0x040..0x43F: 1024-byte TX ring buffer (ROM -> Emulator) */
    u8  txBuf[SLNET_RING_SIZE];

    /* 0x440..0x83F: 1024-byte RX ring buffer (Emulator -> ROM) */
    u8  rxBuf[SLNET_RING_SIZE];
};

struct SlNetBattleWaitOpenPkt
{
    u8  battleKind;
    u8  mapGroup;
    u8  mapNum;
    u8  gender;
    u16 trainerId;
    u16 wildSpecies[2];
    u8  wildLevel[2];
    u8  partyCount;
    u8  reserved;
    u32 rngSeed;
    u32 otId;
    u8  trainerName[8];
    struct Pokemon party3[3];
};

struct SlNetBattleJoinPkt
{
    u8  accepted;
    u8  gender;
    u8  partyCount;
    u8  reserved;
    u16 trainerId;
    u16 reserved2;
    u32 otId;
    u8  trainerName[8];
    struct Pokemon party3[3];
};

struct __attribute__((packed)) SlNetBattleActionPkt
{
    u16 turnSeq;
    u8  battlerId;
    u8  kind;     /* 0 = action, 1 = move+target, 2 = switch mon, 3 = item */
    u16 valueA;   /* B_ACTION_* or move|target or partyId or itemId */
    u16 valueB;
};

struct __attribute__((packed)) SlNetBattleEndPkt
{
    u8  outcome;
    u8  battleKind;
    u16 trainerId;
    u16 defeatedFlag;
};

struct __attribute__((packed)) SlNetSettingsPkt
{
    u8  wildDoubleEnabled;
    u8  reserved;
};

extern struct SouLinkerMailbox gSouLinkerMailbox;

/* Net core */
void SouLinker_Init(void);
void SouLinker_OnFrame(void);
bool8 SouLinker_IsPartnerOnline(void);
u8 SouLinker_GetLocalSlot(void);
bool8 SouLinker_IsWildDoubleEnabled(void);
void SouLinker_SetWildDoubleEnabled(bool8 enabled, bool8 broadcast);
bool8 SouLinker_SendPacket(u8 type, const void *payload, u16 length);
bool8 SouLinker_PopPacket(u8 *outType, void *outPayload, u16 *outLength, u16 maxLen);
void SouLinker_SetLocalState(u8 state, u16 trainerId);
void SouLinker_ProcessIdlePackets(void);

/* Overworld PokeMMO partner */
void SouLinker_OverworldTick(void);
void SouLinker_DespawnPartner(void);

/* Battle wait menu + 2v2 3+3 co-op engine */
void SouLinker_StartBattleTransition(u8 transition);
bool8 SouLinker_IsCoopBattleActive(void);
bool8 SouLinker_IsRemoteBattler(u8 battlerId);
bool8 SouLinker_IsLocalCoopBattler(u8 battlerId);
bool8 SouLinker_IsPartnerDisconnectedInBattle(void);
void SouLinker_HandlePartnerDisconnectInBattle(void);
u8 SouLinker_GetLocalPartyStart(void);
u8 SouLinker_GetLocalPartyEnd(void);
u8 SouLinker_GetPartySlotOwner(u8 partyIndex);
void SouLinker_OnSwapPartySlots(u8 slotA, u8 slotB);
void SouLinker_RecordLocalSwitchSwap(u8 newSlot, u8 targetSlot);
u16 SouLinker_ConsumeRecordedSwitchSwap(void);
u16 SouLinker_PickThematicPartnerSpecies(u16 trainerNum, u16 leadSpecies, u8 leadLevel);
bool8 SouLinker_TryStartTrainerWaitMenu(void);
bool8 SouLinker_TryStartWildCoopWait(void);
void SouLinker_CheckIncomingBattleInviteInOverworld(void);
void SouLinker_OnCreateNpcTrainerParty(struct Pokemon *party, u16 trainerNum);
void SouLinker_OnBattleEndRestoreParty(void);
void SouLinker_SendLocalBattleChoice(u8 battlerId, u8 kind, u16 valueA, u16 valueB);
bool8 SouLinker_TryConsumePartnerBattleChoice(u8 battlerId, u8 kind, u16 *outValueA, u16 *outValueB);
void SouLinker_ResetBattleState(void);

#endif /* GUARD_SOULINKER_COOP_H */
