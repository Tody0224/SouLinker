#ifndef SOULINKER_SLNET_PROTOCOL_H
#define SOULINKER_SLNET_PROTOCOL_H

#include <stdint.h>

#define SLNET_MAGIC_STR   "SLNET001"
#define SLNET_MAGIC_LEN   8
#define SLNET_VERSION     1
#define SLNET_RING_SIZE   1024
#define SLNET_RING_MASK   (SLNET_RING_SIZE - 1)
#define SLNET_MAX_PKT_LEN 512

/* Mailbox flags */
#define SLNET_FLAG_WILD_DOUBLE    (1u << 0)
#define SLNET_FLAG_SHARE_TRAINER  (1u << 1)
#define SLNET_FLAG_AUTO_2ND_MON   (1u << 2)

/* ROM capability bits */
#define SLNET_CAP_OVERWORLD       (1u << 0)
#define SLNET_CAP_TRAINER_COOP    (1u << 1)
#define SLNET_CAP_WILD_COOP       (1u << 2)

/* Pose states */
#define SLNET_STATE_OVERWORLD       0
#define SLNET_STATE_WAITING_TRAINER 1
#define SLNET_STATE_IN_BATTLE       2
#define SLNET_STATE_WAITING_WILD    3

/* Avatar modes */
#define SLNET_AVATAR_WALK 0
#define SLNET_AVATAR_RUN  1
#define SLNET_AVATAR_BIKE 2
#define SLNET_AVATAR_SURF 3

/* Reliable packet types */
#define SLNET_PKT_BATTLE_WAIT_OPEN 0x10
#define SLNET_PKT_BATTLE_JOIN      0x11
#define SLNET_PKT_BATTLE_CANCEL    0x12
#define SLNET_PKT_BATTLE_ACTION    0x20
#define SLNET_PKT_BATTLE_SWITCH_IN 0x21
#define SLNET_PKT_BATTLE_END       0x22
#define SLNET_PKT_FLAG_SYNC        0x30
#define SLNET_PKT_SETTINGS_SYNC    0x31

#pragma pack(push, 1)
struct SlNetPose {
    uint8_t  mapGroup;
    uint8_t  mapNum;
    int16_t  x;
    int16_t  y;
    uint8_t  facing;
    uint8_t  avatarMode;
    uint8_t  gender;
    uint8_t  state;
    uint16_t trainerId;
    uint16_t seq;
    uint16_t flags;
};

struct SlNetPacketHeader {
    uint8_t  type;
    uint8_t  flags;
    uint16_t length;
};

struct SouLinkerMailbox {
    /* 0x000..0x01F: 32-byte header */
    uint8_t  magic[SLNET_MAGIC_LEN];
    uint16_t version;
    uint8_t  connected;
    uint8_t  localSlot;
    uint8_t  partnerOnline;
    uint8_t  partnerCount;
    uint16_t rttMs;
    uint16_t flags;
    uint16_t romCapabilities;
    uint32_t frameCounter;
    uint16_t txHead;
    uint16_t txTail;
    uint16_t rxHead;
    uint16_t rxTail;

    /* 0x020..0x02F: 16-byte local pose (ROM -> Emulator) */
    struct SlNetPose localPose;

    /* 0x030..0x03F: 16-byte partner pose (Emulator -> ROM) */
    struct SlNetPose partnerPose;

    /* 0x040..0x43F: 1024-byte TX ring buffer (ROM -> Emulator) */
    uint8_t  txBuf[SLNET_RING_SIZE];

    /* 0x440..0x83F: 1024-byte RX ring buffer (Emulator -> ROM) */
    uint8_t  rxBuf[SLNET_RING_SIZE];
};
#pragma pack(pop)

#endif /* SOULINKER_SLNET_PROTOCOL_H */
