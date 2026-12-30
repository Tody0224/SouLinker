#include "global.h"
#include "event_data.h"
#include "event_object_movement.h"
#include "field_player_avatar.h"
#include "fieldmap.h"
#include "overworld.h"
#include "script.h"
#include "constants/event_object_movement.h"
#include "constants/event_objects.h"
#include "constants/trainer_types.h"
#include "soulinker_coop.h"

static EWRAM_DATA u8 sPartnerObjId = OBJECT_EVENTS_COUNT;
static EWRAM_DATA u8 sPartnerGfxId = 0xFF;
static EWRAM_DATA s16 sPartnerLastX = -1;
static EWRAM_DATA s16 sPartnerLastY = -1;
static EWRAM_DATA u8 sPartnerLastMapGroup = 0xFF;
static EWRAM_DATA u8 sPartnerLastMapNum = 0xFF;

static u8 GetLocalAvatarMode(void)
{
    if (gPlayerAvatar.flags & PLAYER_AVATAR_FLAG_SURFING)
        return SLNET_AVATAR_SURF;
    if (gPlayerAvatar.flags & (PLAYER_AVATAR_FLAG_MACH_BIKE | PLAYER_AVATAR_FLAG_ACRO_BIKE))
        return SLNET_AVATAR_BIKE;
    if (gPlayerAvatar.runningState == MOVING && (gPlayerAvatar.flags & PLAYER_AVATAR_FLAG_DASH))
        return SLNET_AVATAR_RUN;
    return SLNET_AVATAR_WALK;
}

static u8 ResolvePartnerGraphicsId(u8 gender, u8 avatarMode)
{
    if (gender == FEMALE)
    {
        if (avatarMode == SLNET_AVATAR_SURF)
            return OBJ_EVENT_GFX_GREEN_SURF;
        if (avatarMode == SLNET_AVATAR_BIKE)
            return OBJ_EVENT_GFX_GREEN_BIKE;
        return OBJ_EVENT_GFX_GREEN_NORMAL;
    }
    else
    {
        if (avatarMode == SLNET_AVATAR_SURF)
            return OBJ_EVENT_GFX_RED_SURF;
        if (avatarMode == SLNET_AVATAR_BIKE)
            return OBJ_EVENT_GFX_RED_BIKE;
        return OBJ_EVENT_GFX_RED_NORMAL;
    }
}

static u8 GetFaceActionForDir(u8 dir)
{
    switch (dir)
    {
    case DIR_NORTH: return MOVEMENT_ACTION_FACE_UP;
    case DIR_WEST:  return MOVEMENT_ACTION_FACE_LEFT;
    case DIR_EAST:  return MOVEMENT_ACTION_FACE_RIGHT;
    default:        return MOVEMENT_ACTION_FACE_DOWN;
    }
}

static u8 GetWalkActionForDir(u8 dir, u8 avatarMode)
{
    bool8 fast = (avatarMode == SLNET_AVATAR_RUN || avatarMode == SLNET_AVATAR_BIKE);
    switch (dir)
    {
    case DIR_NORTH: return fast ? MOVEMENT_ACTION_WALK_FAST_UP : MOVEMENT_ACTION_WALK_NORMAL_UP;
    case DIR_WEST:  return fast ? MOVEMENT_ACTION_WALK_FAST_LEFT : MOVEMENT_ACTION_WALK_NORMAL_LEFT;
    case DIR_EAST:  return fast ? MOVEMENT_ACTION_WALK_FAST_RIGHT : MOVEMENT_ACTION_WALK_NORMAL_RIGHT;
    default:        return fast ? MOVEMENT_ACTION_WALK_FAST_DOWN : MOVEMENT_ACTION_WALK_NORMAL_DOWN;
    }
}

static void PublishLocalPose(void)
{
    s16 x, y;
    u8 facing;
    u8 avatarMode;
    u8 gender;
    u16 flags;
    struct SlNetPose *lp = &gSouLinkerMailbox.localPose;

    if (gSaveBlock1Ptr == NULL || gSaveBlock2Ptr == NULL)
        return;

    PlayerGetDestCoords(&x, &y);
    facing = GetPlayerFacingDirection();
    avatarMode = GetLocalAvatarMode();
    gender = gSaveBlock2Ptr->playerGender;
    flags = 0;
    if (gPlayerAvatar.runningState == MOVING)
        flags |= 1;
    if (SouLinker_IsWildDoubleEnabled())
        flags |= 2;

    if (lp->mapGroup != (u8)gSaveBlock1Ptr->location.mapGroup
     || lp->mapNum != (u8)gSaveBlock1Ptr->location.mapNum
     || lp->x != x
     || lp->y != y
     || lp->facing != facing
     || lp->avatarMode != avatarMode
     || lp->gender != gender
     || lp->flags != flags)
    {
        lp->mapGroup = (u8)gSaveBlock1Ptr->location.mapGroup;
        lp->mapNum = (u8)gSaveBlock1Ptr->location.mapNum;
        lp->x = x;
        lp->y = y;
        lp->facing = facing;
        lp->avatarMode = avatarMode;
        lp->gender = gender;
        lp->flags = flags;
        lp->seq++;
    }
}

void SouLinker_DespawnPartner(void)
{
    if (sPartnerLastMapGroup != 0xFF)
    {
        RemoveObjectEventByLocalIdAndMap(LOCALID_SOULINKER_PARTNER, sPartnerLastMapNum, sPartnerLastMapGroup);
    }
    else if (gSaveBlock1Ptr != NULL)
    {
        RemoveObjectEventByLocalIdAndMap(
            LOCALID_SOULINKER_PARTNER,
            (u8)gSaveBlock1Ptr->location.mapNum,
            (u8)gSaveBlock1Ptr->location.mapGroup
        );
    }
    sPartnerObjId = OBJECT_EVENTS_COUNT;
    sPartnerGfxId = 0xFF;
    sPartnerLastX = -1;
    sPartnerLastY = -1;
    sPartnerLastMapGroup = 0xFF;
    sPartnerLastMapNum = 0xFF;
}

static void SyncPartnerObjectEvent(void)
{
    const struct SlNetPose *pp = &gSouLinkerMailbox.partnerPose;
    u8 curGroup;
    u8 curNum;
    u8 desiredGfx;
    struct ObjectEvent *obj;
    s16 dx, dy;

    if (!SouLinker_IsPartnerOnline() || pp->seq == 0 || gSaveBlock1Ptr == NULL)
    {
        if (sPartnerObjId < OBJECT_EVENTS_COUNT)
            SouLinker_DespawnPartner();
        return;
    }

    curGroup = (u8)gSaveBlock1Ptr->location.mapGroup;
    curNum = (u8)gSaveBlock1Ptr->location.mapNum;

    if (pp->mapGroup != curGroup || pp->mapNum != curNum)
    {
        if (sPartnerObjId < OBJECT_EVENTS_COUNT)
            SouLinker_DespawnPartner();
        return;
    }

    /* Validate partner object is still alive and belongs to this map */
    if (sPartnerObjId < OBJECT_EVENTS_COUNT)
    {
        obj = &gObjectEvents[sPartnerObjId];
        if (!obj->active || obj->localId != LOCALID_SOULINKER_PARTNER
         || sPartnerLastMapGroup != curGroup || sPartnerLastMapNum != curNum)
        {
            sPartnerObjId = OBJECT_EVENTS_COUNT;
        }
    }

    desiredGfx = ResolvePartnerGraphicsId(pp->gender, pp->avatarMode);

    if (sPartnerObjId >= OBJECT_EVENTS_COUNT)
    {
        /* Spawn dynamic partner ObjectEvent using existing Red/Leaf graphics (no new sprites!) */
        int spawned = SpawnSpecialObjectEventParameterized(
            desiredGfx,
            MOVEMENT_TYPE_FACE_DOWN,
            LOCALID_SOULINKER_PARTNER,
            pp->x - MAP_OFFSET,
            pp->y - MAP_OFFSET,
            3
        );
        if (spawned < 0 || spawned >= OBJECT_EVENTS_COUNT)
            return;

        sPartnerObjId = (u8)spawned;
        sPartnerGfxId = desiredGfx;
        sPartnerLastMapGroup = curGroup;
        sPartnerLastMapNum = curNum;
        sPartnerLastX = pp->x;
        sPartnerLastY = pp->y;
        obj = &gObjectEvents[sPartnerObjId];
        obj->trainerType = TRAINER_TYPE_NONE;
        ObjectEventTurn(obj, pp->facing ? pp->facing : DIR_SOUTH);
        return;
    }

    obj = &gObjectEvents[sPartnerObjId];
    if (desiredGfx != sPartnerGfxId)
    {
        ObjectEventSetGraphicsId(obj, desiredGfx);
        sPartnerGfxId = desiredGfx;
    }

    if (ObjectEventIsMovementOverridden(obj) && !ObjectEventClearHeldMovementIfFinished(obj))
        return;

    dx = pp->x - obj->currentCoords.x;
    dy = pp->y - obj->currentCoords.y;

    if (dx == 0 && dy == 0)
    {
        if (pp->facing >= DIR_SOUTH && pp->facing <= DIR_EAST && obj->facingDirection != pp->facing)
            ObjectEventSetHeldMovement(obj, GetFaceActionForDir(pp->facing));
    }
    else if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1 && (dx == 0 || dy == 0))
    {
        u8 stepDir = DIR_SOUTH;
        if (dy < 0) stepDir = DIR_NORTH;
        else if (dy > 0) stepDir = DIR_SOUTH;
        else if (dx < 0) stepDir = DIR_WEST;
        else if (dx > 0) stepDir = DIR_EAST;
        ObjectEventSetHeldMovement(obj, GetWalkActionForDir(stepDir, pp->avatarMode));
    }
    else
    {
        /* Teleport / warp catch-up */
        ObjectEventClearHeldMovement(obj);
        MoveObjectEventToMapCoords(obj, pp->x, pp->y);
        if (pp->facing >= DIR_SOUTH && pp->facing <= DIR_EAST)
            ObjectEventTurn(obj, pp->facing);
    }

    sPartnerLastX = pp->x;
    sPartnerLastY = pp->y;
}

void SouLinker_OverworldTick(void)
{
    PublishLocalPose();
    SyncPartnerObjectEvent();
    if (!ArePlayerFieldControlsLocked() && !ScriptContext_IsEnabled())
    {
        SouLinker_CheckIncomingBattleInviteInOverworld();
    }
}
