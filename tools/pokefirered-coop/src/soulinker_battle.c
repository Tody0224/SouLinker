#include "global.h"
#include "battle.h"
#include "battle_main.h"
#include "battle_setup.h"
#include "battle_transition.h"
#include "event_data.h"
#include "event_object_movement.h"
#include "field_message_box.h"
#include "field_player_avatar.h"
#include "field_screen_effect.h"
#include "main.h"
#include "overworld.h"
#include "pokemon.h"
#include "random.h"
#include "script.h"
#include "sound.h"
#include "string_util.h"
#include "task.h"
#include "constants/battle.h"
#include "constants/songs.h"
#include "constants/species.h"
#include "constants/trainers.h"
#include "soulinker_coop.h"

#define SLNET_ACTION_QUEUE_CAP 8
#define SLNET_OWNER_NONE 0xFF

struct SlNetQueuedChoice
{
    u8  used;
    u8  battlerId;
    u8  kind;
    u8  reserved;
    u16 valueA;
    u16 valueB;
};

static EWRAM_DATA bool8 sCoopBattleActive = FALSE;
static EWRAM_DATA bool8 sCoopBattleIsGuest = FALSE;
static EWRAM_DATA bool8 sCoopBattleIsWild = FALSE;
static EWRAM_DATA bool8 sCoopPartnerDisconnected = FALSE;
static EWRAM_DATA u16 sCoopTrainerId = 0;
static EWRAM_DATA u8 sLocalUsedPartyCount = 0;
static EWRAM_DATA u16 sBattleTurnSeq = 0;
static EWRAM_DATA u16 sLastSwitchSwapPacked = 0xFFFF;
static EWRAM_DATA u8 sMergedSlotOwner[PARTY_SIZE];
static EWRAM_DATA u8 sMergedOrigIndex[PARTY_SIZE];
static EWRAM_DATA struct Pokemon sLocalPartyBackup[PARTY_SIZE];
static EWRAM_DATA struct SlNetBattleWaitOpenPkt sPendingInvite;
static EWRAM_DATA bool8 sHasPendingInvite = FALSE;
static EWRAM_DATA bool8 sWaitTaskRunning = FALSE;
static EWRAM_DATA bool8 sInviteTaskRunning = FALSE;
static EWRAM_DATA u32 sSharedBattleSeed = 0;
static EWRAM_DATA struct SlNetQueuedChoice sPartnerChoices[SLNET_ACTION_QUEUE_CAP];
static EWRAM_DATA u8 sPktScratch[SLNET_MAX_PKT_LEN];

static const u8 sText_CoopWaitTrainer[] = _("CO-OP: Aguardando parceiro...\nA: Ir sozinho   B: Cancelar");
static const u8 sText_CoopWaitWild[] = _("CO-OP SELVAGEM: Aguardando...\nA: Ir sozinho   B: Fugir");
static const u8 sText_CoopInviteTrainer[] = _("CO-OP: Parceiro aguardando luta!\nA: Entrar em Dupla   B: Recusar");
static const u8 sText_CoopInviteWild[] = _("CO-OP: Selvagem em Dupla!\nA: Entrar em Dupla   B: Recusar");

static void Task_SouLinkerWaitTrainer(u8 taskId);
static void Task_SouLinkerWaitWild(u8 taskId);
static void Task_SouLinkerIncomingInvite(u8 taskId);
static void CB2_EndSouLinkerGuestBattle(void);

bool8 SouLinker_IsCoopBattleActive(void)
{
    return sCoopBattleActive;
}

bool8 SouLinker_IsPartnerDisconnectedInBattle(void)
{
    return sCoopPartnerDisconnected;
}

void SouLinker_HandlePartnerDisconnectInBattle(void)
{
    if (sCoopBattleActive)
        sCoopPartnerDisconnected = TRUE;
}

bool8 SouLinker_IsRemoteBattler(u8 battlerId)
{
    if (!sCoopBattleActive || sCoopPartnerDisconnected)
        return FALSE;
    if (SouLinker_GetLocalSlot() == 0)
        return (battlerId == 2);
    return (battlerId == 0);
}

bool8 SouLinker_IsLocalCoopBattler(u8 battlerId)
{
    if (!sCoopBattleActive || sCoopPartnerDisconnected)
        return FALSE;
    if (SouLinker_GetLocalSlot() == 0)
        return (battlerId == 0);
    return (battlerId == 2);
}

u8 SouLinker_GetLocalPartyStart(void)
{
    u32 i;
    u8 localSlot = SouLinker_GetLocalSlot();
    for (i = 0; i < PARTY_SIZE; i++)
    {
        if (sMergedSlotOwner[i] == localSlot)
            return (u8)i;
    }
    return 0;
}

u8 SouLinker_GetLocalPartyEnd(void)
{
    s32 i;
    u8 localSlot = SouLinker_GetLocalSlot();
    for (i = PARTY_SIZE - 1; i >= 0; i--)
    {
        if (sMergedSlotOwner[i] == localSlot)
            return (u8)i;
    }
    return PARTY_SIZE - 1;
}

u8 SouLinker_GetPartySlotOwner(u8 partyIndex)
{
    if (partyIndex >= PARTY_SIZE)
        return SLNET_OWNER_NONE;
    return sMergedSlotOwner[partyIndex];
}

void SouLinker_OnSwapPartySlots(u8 slotA, u8 slotB)
{
    u8 tmpOwner;
    u8 tmpIdx;
    if (!sCoopBattleActive || slotA >= PARTY_SIZE || slotB >= PARTY_SIZE || slotA == slotB)
        return;

    tmpOwner = sMergedSlotOwner[slotA];
    sMergedSlotOwner[slotA] = sMergedSlotOwner[slotB];
    sMergedSlotOwner[slotB] = tmpOwner;

    tmpIdx = sMergedOrigIndex[slotA];
    sMergedOrigIndex[slotA] = sMergedOrigIndex[slotB];
    sMergedOrigIndex[slotB] = tmpIdx;
}

void SouLinker_RecordLocalSwitchSwap(u8 newSlot, u8 targetSlot)
{
    sLastSwitchSwapPacked = (u16)(newSlot | ((u16)targetSlot << 8));
}

u16 SouLinker_ConsumeRecordedSwitchSwap(void)
{
    u16 packed = sLastSwitchSwapPacked;
    sLastSwitchSwapPacked = 0xFFFF;
    return packed;
}

void SouLinker_ResetBattleState(void)
{
    u32 i;
    sCoopBattleActive = FALSE;
    sCoopBattleIsGuest = FALSE;
    sCoopBattleIsWild = FALSE;
    sCoopPartnerDisconnected = FALSE;
    sCoopTrainerId = 0;
    sLocalUsedPartyCount = 0;
    sBattleTurnSeq = 0;
    sLastSwitchSwapPacked = 0xFFFF;
    sWaitTaskRunning = FALSE;
    sInviteTaskRunning = FALSE;
    for (i = 0; i < PARTY_SIZE; i++)
    {
        sMergedSlotOwner[i] = SLNET_OWNER_NONE;
        sMergedOrigIndex[i] = SLNET_OWNER_NONE;
    }
    for (i = 0; i < SLNET_ACTION_QUEUE_CAP; i++)
        sPartnerChoices[i].used = FALSE;
}

static u8 CopyTopThreeParty(struct Pokemon *dst3)
{
    u8 count = 0;
    u32 i;
    for (i = 0; i < 3; i++)
    {
        ZeroMonData(&dst3[i]);
        if (GetMonData(&gPlayerParty[i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE)
        {
            dst3[count] = gPlayerParty[i];
            count++;
        }
    }
    return count;
}

static void PrepareMergedCoopParty(const struct Pokemon *partnerTop3, u8 partnerCount, u32 sharedSeed)
{
    u32 i;
    u8 dst = 0;
    struct Pokemon localTop3[3];
    u8 localCount = CopyTopThreeParty(localTop3);
    u8 localSlot = SouLinker_GetLocalSlot();
    const struct Pokemon *slot0Mons = (localSlot == 0) ? localTop3 : partnerTop3;
    u8 slot0Count = (localSlot == 0) ? localCount : partnerCount;
    const struct Pokemon *slot1Mons = (localSlot == 0) ? partnerTop3 : localTop3;
    u8 slot1Count = (localSlot == 0) ? partnerCount : localCount;

    if (slot0Count > 3)
        slot0Count = 3;
    if (slot1Count > 3)
        slot1Count = 3;

    for (i = 0; i < PARTY_SIZE; i++)
    {
        sLocalPartyBackup[i] = gPlayerParty[i];
        sMergedSlotOwner[i] = SLNET_OWNER_NONE;
        sMergedOrigIndex[i] = SLNET_OWNER_NONE;
    }

    sLocalUsedPartyCount = localCount;
    ZeroPlayerPartyMons();

    /*
     * Build a CONTIGUOUS, gap-free gPlayerParty[] so vanilla BATTLE_TYPE_DOUBLE
     * party menu, faint checks, EXP share, and switching work cleanly even when
     * each player only has 1 Pokemon (e.g. Oak's Lab Rival battle).
     * Both P1 and P2 assemble the exact same slot order: P1's mons then P2's mons.
     */
    for (i = 0; i < slot0Count && dst < PARTY_SIZE; i++)
    {
        if (GetMonData((struct Pokemon *)&slot0Mons[i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE)
        {
            gPlayerParty[dst] = slot0Mons[i];
            sMergedSlotOwner[dst] = 0;
            sMergedOrigIndex[dst] = (u8)i;
            dst++;
        }
    }
    for (i = 0; i < slot1Count && dst < PARTY_SIZE; i++)
    {
        if (GetMonData((struct Pokemon *)&slot1Mons[i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE)
        {
            gPlayerParty[dst] = slot1Mons[i];
            sMergedSlotOwner[dst] = 1;
            sMergedOrigIndex[dst] = (u8)i;
            dst++;
        }
    }

    CalculatePlayerPartyCount();
    gRngValue = sharedSeed;
    sSharedBattleSeed = sharedSeed;
    sBattleTurnSeq = 0;
    sLastSwitchSwapPacked = 0xFFFF;
    sCoopPartnerDisconnected = FALSE;
    for (i = 0; i < SLNET_ACTION_QUEUE_CAP; i++)
        sPartnerChoices[i].used = FALSE;
}

void SouLinker_OnBattleEndRestoreParty(void)
{
    u32 i, k;
    u8 localSlot;
    bool8 restored[PARTY_SIZE];
    struct SlNetBattleEndPkt endPkt;

    if (!sCoopBattleActive)
        return;

    localSlot = SouLinker_GetLocalSlot();
    for (i = 0; i < PARTY_SIZE; i++)
        restored[i] = FALSE;

    /* Primary restore: use owner + original index map (tracks all mid-battle swaps) */
    for (i = 0; i < PARTY_SIZE; i++)
    {
        u8 origIdx = sMergedOrigIndex[i];
        if (sMergedSlotOwner[i] == localSlot
         && origIdx < PARTY_SIZE
         && !restored[origIdx]
         && GetMonData(&gPlayerParty[i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE)
        {
            sLocalPartyBackup[origIdx] = gPlayerParty[i];
            restored[origIdx] = TRUE;
        }
    }

    /* Safety fallback: match by (personality, otId) if any battle routine reordered slots directly */
    for (k = 0; k < sLocalUsedPartyCount && k < 3; k++)
    {
        u32 origPid;
        u32 origOtId;
        if (restored[k])
            continue;
        origPid = GetMonData(&sLocalPartyBackup[k], MON_DATA_PERSONALITY);
        origOtId = GetMonData(&sLocalPartyBackup[k], MON_DATA_OT_ID);
        for (i = 0; i < PARTY_SIZE; i++)
        {
            if (GetMonData(&gPlayerParty[i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE
             && GetMonData(&gPlayerParty[i], MON_DATA_PERSONALITY) == origPid
             && GetMonData(&gPlayerParty[i], MON_DATA_OT_ID) == origOtId)
            {
                sLocalPartyBackup[k] = gPlayerParty[i];
                restored[k] = TRUE;
                break;
            }
        }
    }

    for (i = 0; i < PARTY_SIZE; i++)
        gPlayerParty[i] = sLocalPartyBackup[i];
    CalculatePlayerPartyCount();

    if (!sCoopBattleIsWild && gBattleOutcome == B_OUTCOME_WON && sCoopTrainerId != 0)
    {
        FlagSet(TRAINER_FLAGS_START + sCoopTrainerId);
        endPkt.outcome = gBattleOutcome;
        endPkt.battleKind = SLNET_BATTLE_KIND_TRAINER;
        endPkt.trainerId = sCoopTrainerId;
        endPkt.defeatedFlag = TRAINER_FLAGS_START + sCoopTrainerId;
        SouLinker_SendPacket(SLNET_PKT_BATTLE_END, &endPkt, sizeof(endPkt));
    }

    SouLinker_ResetBattleState();
    SouLinker_SetLocalState(SLNET_STATE_OVERWORLD, 0);
}

static void CB2_EndSouLinkerGuestBattle(void)
{
    SouLinker_OnBattleEndRestoreParty();
    if (gBattleOutcome == B_OUTCOME_LOST || gBattleOutcome == B_OUTCOME_DREW)
        SetMainCallback2(CB2_WhiteOut);
    else
        SetMainCallback2(CB2_ReturnToField);
}

static u16 PickDistinctSpecies(u16 leadSpecies, u16 primary, u16 secondary, u16 tertiary)
{
    if (primary != SPECIES_NONE && primary != leadSpecies)
        return primary;
    if (secondary != SPECIES_NONE && secondary != leadSpecies)
        return secondary;
    if (tertiary != SPECIES_NONE && tertiary != leadSpecies)
        return tertiary;
    return (leadSpecies == SPECIES_PIDGEY) ? SPECIES_RATTATA : SPECIES_PIDGEY;
}

u16 SouLinker_PickThematicPartnerSpecies(u16 trainerNum, u16 leadSpecies, u8 leadLevel)
{
    u8 trainerClass = gTrainers[trainerNum].trainerClass;
    u8 tier = (leadLevel >= 36) ? 2 : ((leadLevel >= 22) ? 1 : 0);
    u8 leadType;

    /* Oak's Lab First Rival Battle: iconic Route 22 companion Pidgey */
    if (trainerNum == TRAINER_RIVAL_OAKS_LAB_SQUIRTLE
     || trainerNum == TRAINER_RIVAL_OAKS_LAB_BULBASAUR
     || trainerNum == TRAINER_RIVAL_OAKS_LAB_CHARMANDER)
    {
        return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEY, SPECIES_RATTATA, SPECIES_SPEAROW);
    }

    switch (trainerClass)
    {
    case TRAINER_CLASS_RIVAL_EARLY:
        return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEY, SPECIES_RATTATA, SPECIES_ABRA);
    case TRAINER_CLASS_RIVAL_LATE:
    case TRAINER_CLASS_CHAMPION:
        return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEOT, SPECIES_ALAKAZAM, SPECIES_GYARADOS);
    case TRAINER_CLASS_BUG_CATCHER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_CATERPIE, SPECIES_WEEDLE, SPECIES_METAPOD);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_BEEDRILL, SPECIES_BUTTERFREE, SPECIES_VENONAT);
        return PickDistinctSpecies(leadSpecies, SPECIES_SCYTHER, SPECIES_VENOMOTH, SPECIES_PINSIR);
    case TRAINER_CLASS_YOUNGSTER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_RATTATA, SPECIES_EKANS, SPECIES_SANDSHREW);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_RATICATE, SPECIES_MANKEY, SPECIES_NIDORINO);
        return PickDistinctSpecies(leadSpecies, SPECIES_FEAROW, SPECIES_ARBOK, SPECIES_SANDSLASH);
    case TRAINER_CLASS_LASS:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEY, SPECIES_NIDORAN_F, SPECIES_ODDISH);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_CLEFAIRY, SPECIES_JIGGLYPUFF, SPECIES_MEOWTH);
        return PickDistinctSpecies(leadSpecies, SPECIES_WIGGLYTUFF, SPECIES_CLEFABLE, SPECIES_NIDOQUEEN);
    case TRAINER_CLASS_CAMPER:
    case TRAINER_CLASS_PICNICKER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_SPEAROW, SPECIES_SANDSHREW, SPECIES_ODDISH);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_WEEPINBELL, SPECIES_SANDSLASH, SPECIES_PIDGEOTTO);
        return PickDistinctSpecies(leadSpecies, SPECIES_NIDORINA, SPECIES_RAICHU, SPECIES_FEAROW);
    case TRAINER_CLASS_HIKER:
    case TRAINER_CLASS_RUIN_MANIAC:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_GEODUDE, SPECIES_MACHOP, SPECIES_SANDSHREW);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_GRAVELER, SPECIES_ONIX, SPECIES_MACHOKE);
        return PickDistinctSpecies(leadSpecies, SPECIES_RHYDON, SPECIES_GOLEM, SPECIES_SANDSLASH);
    case TRAINER_CLASS_CHANNELER:
        /* Lavender Pokemon Tower thematic companions */
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_CUBONE, SPECIES_GASTLY, SPECIES_DROWZEE);
        return PickDistinctSpecies(leadSpecies, SPECIES_HAUNTER, SPECIES_CUBONE, SPECIES_MAROWAK);
    case TRAINER_CLASS_BIKER:
        if (tier <= 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_GRIMER, SPECIES_KOFFING, SPECIES_EKANS);
        return PickDistinctSpecies(leadSpecies, SPECIES_WEEZING, SPECIES_MUK, SPECIES_ARBOK);
    case TRAINER_CLASS_BIRD_KEEPER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEOTTO, SPECIES_SPEAROW, SPECIES_DODUO);
        return PickDistinctSpecies(leadSpecies, SPECIES_FEAROW, SPECIES_DODRIO, SPECIES_PIDGEOT);
    case TRAINER_CLASS_BLACK_BELT:
    case TRAINER_CLASS_CUE_BALL:
    case TRAINER_CLASS_CRUSH_GIRL:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_MANKEY, SPECIES_MACHOP, SPECIES_POLIWHIRL);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_MACHOKE, SPECIES_PRIMEAPE, SPECIES_POLIWHIRL);
        return PickDistinctSpecies(leadSpecies, SPECIES_HITMONLEE, SPECIES_HITMONCHAN, SPECIES_POLIWRATH);
    case TRAINER_CLASS_BURGLAR:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_VULPIX, SPECIES_GROWLITHE, SPECIES_PONYTA);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_PONYTA, SPECIES_VULPIX, SPECIES_GROWLITHE);
        return PickDistinctSpecies(leadSpecies, SPECIES_MAGMAR, SPECIES_ARCANINE, SPECIES_RAPIDASH);
    case TRAINER_CLASS_ENGINEER:
    case TRAINER_CLASS_ROCKER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_VOLTORB, SPECIES_MAGNEMITE, SPECIES_PIKACHU);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_MAGNETON, SPECIES_PIKACHU, SPECIES_ELECTRODE);
        return PickDistinctSpecies(leadSpecies, SPECIES_ELECTABUZZ, SPECIES_RAICHU, SPECIES_MAGNETON);
    case TRAINER_CLASS_FISHERMAN:
    case TRAINER_CLASS_SWIMMER_M:
    case TRAINER_CLASS_SWIMMER_F:
    case TRAINER_CLASS_SAILOR:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_HORSEA, SPECIES_TENTACOOL, SPECIES_KRABBY);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_SEADRA, SPECIES_STARYU, SPECIES_POLIWHIRL);
        return PickDistinctSpecies(leadSpecies, SPECIES_TENTACRUEL, SPECIES_GOLDUCK, SPECIES_SEAKING);
    case TRAINER_CLASS_GENTLEMAN:
        if (tier <= 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_GROWLITHE, SPECIES_PIKACHU, SPECIES_MEOWTH);
        return PickDistinctSpecies(leadSpecies, SPECIES_ARCANINE, SPECIES_RAICHU, SPECIES_PERSIAN);
    case TRAINER_CLASS_BEAUTY:
    case TRAINER_CLASS_AROMA_LADY:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_ODDISH, SPECIES_BELLSPROUT, SPECIES_TANGELA);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_GLOOM, SPECIES_WEEPINBELL, SPECIES_TANGELA);
        return PickDistinctSpecies(leadSpecies, SPECIES_VILEPLUME, SPECIES_VICTREEBEL, SPECIES_EXEGGUTOR);
    case TRAINER_CLASS_PSYCHIC:
    case TRAINER_CLASS_JUGGLER:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_DROWZEE, SPECIES_ABRA, SPECIES_SLOWPOKE);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_KADABRA, SPECIES_MR_MIME, SPECIES_HYPNO);
        return PickDistinctSpecies(leadSpecies, SPECIES_HYPNO, SPECIES_SLOWBRO, SPECIES_ALAKAZAM);
    case TRAINER_CLASS_POKEMANIAC:
        if (tier <= 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_CUBONE, SPECIES_SLOWPOKE, SPECIES_RHYHORN);
        return PickDistinctSpecies(leadSpecies, SPECIES_KANGASKHAN, SPECIES_LICKITUNG, SPECIES_NIDOKING);
    case TRAINER_CLASS_SCIENTIST:
    case TRAINER_CLASS_SUPER_NERD:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_GRIMER, SPECIES_VOLTORB, SPECIES_KOFFING);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_MAGNEMITE, SPECIES_KOFFING, SPECIES_ELECTRODE);
        return PickDistinctSpecies(leadSpecies, SPECIES_MAGNETON, SPECIES_WEEZING, SPECIES_PORYGON);
    case TRAINER_CLASS_TEAM_ROCKET:
    case TRAINER_CLASS_BOSS:
        if (tier == 0)
            return PickDistinctSpecies(leadSpecies, SPECIES_ZUBAT, SPECIES_EKANS, SPECIES_RATTATA);
        if (tier == 1)
            return PickDistinctSpecies(leadSpecies, SPECIES_GOLBAT, SPECIES_KOFFING, SPECIES_RATICATE);
        return PickDistinctSpecies(leadSpecies, SPECIES_ARBOK, SPECIES_WEEZING, SPECIES_HYPNO);
    case TRAINER_CLASS_TAMER:
        return PickDistinctSpecies(leadSpecies, SPECIES_ARBOK, SPECIES_TAUROS, SPECIES_SANDSLASH);
    case TRAINER_CLASS_PAINTER:
        return PickDistinctSpecies(leadSpecies, SPECIES_MR_MIME, SPECIES_DITTO, SPECIES_CLEFABLE);
    case TRAINER_CLASS_PKMN_BREEDER:
    case TRAINER_CLASS_PKMN_RANGER:
    case TRAINER_CLASS_COOLTRAINER:
        return PickDistinctSpecies(leadSpecies, SPECIES_KANGASKHAN, SPECIES_CLEFABLE, SPECIES_RAPIDASH);
    default:
        break;
    }

    /* Fallback by primary type of lead Pokemon so any trainer class stays thematic */
    leadType = gSpeciesInfo[leadSpecies].types[0];
    switch (leadType)
    {
    case TYPE_WATER:    return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_SEADRA : SPECIES_HORSEA, SPECIES_STARYU, SPECIES_GOLDUCK);
    case TYPE_FIRE:     return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_NINETALES : SPECIES_VULPIX, SPECIES_GROWLITHE, SPECIES_PONYTA);
    case TYPE_GRASS:    return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_GLOOM : SPECIES_ODDISH, SPECIES_BELLSPROUT, SPECIES_TANGELA);
    case TYPE_ELECTRIC: return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_MAGNETON : SPECIES_MAGNEMITE, SPECIES_VOLTORB, SPECIES_PIKACHU);
    case TYPE_BUG:      return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_VENOMOTH : SPECIES_CATERPIE, SPECIES_WEEDLE, SPECIES_PARAS);
    case TYPE_POISON:   return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_WEEZING : SPECIES_EKANS, SPECIES_KOFFING, SPECIES_GRIMER);
    case TYPE_ROCK:
    case TYPE_GROUND:   return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_GRAVELER : SPECIES_GEODUDE, SPECIES_SANDSHREW, SPECIES_DIGLETT);
    case TYPE_FIGHTING: return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_MACHOKE : SPECIES_MANKEY, SPECIES_MACHOP, SPECIES_PRIMEAPE);
    case TYPE_PSYCHIC:  return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_HYPNO : SPECIES_DROWZEE, SPECIES_KADABRA, SPECIES_MR_MIME);
    case TYPE_GHOST:    return PickDistinctSpecies(leadSpecies, SPECIES_HAUNTER, SPECIES_CUBONE, SPECIES_GASTLY);
    case TYPE_FLYING:   return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_FEAROW : SPECIES_PIDGEY, SPECIES_SPEAROW, SPECIES_DODUO);
    default:            return PickDistinctSpecies(leadSpecies, tier >= 2 ? SPECIES_RATICATE : SPECIES_PIDGEY, SPECIES_RATTATA, SPECIES_MEOWTH);
    }
}

static u16 PickDeterministicRandomPartnerSpecies(u16 trainerNum, u16 leadSpecies)
{
    /* Exclude legendaries/mythicals (Articuno..Mew, Johto/Hoenn legendaries) for safe future BPS rebuilds */
    u32 hash = (sSharedBattleSeed ^ ((u32)trainerNum * 0x9E3779B1u) ^ ((u32)leadSpecies * 0x85EBCA6Bu));
    u32 attempts;
    hash ^= hash >> 16;
    hash *= 0x7FEB352Du;
    hash ^= hash >> 15;
    for (attempts = 0; attempts < 16; attempts++)
    {
        u16 cand = (u16)(1 + ((hash + attempts * 37u) % 151u));
        if (cand != leadSpecies && cand != SPECIES_ARTICUNO && cand != SPECIES_ZAPDOS
            && cand != SPECIES_MOLTRES && cand != SPECIES_MEWTWO && cand != SPECIES_MEW)
            return cand;
    }
    return PickDistinctSpecies(leadSpecies, SPECIES_PIDGEY, SPECIES_RATTATA, SPECIES_EEVEE);
}

void SouLinker_OnCreateNpcTrainerParty(struct Pokemon *party, u16 trainerNum)
{
    u16 leadSpecies;
    u16 partnerSpecies;
    u8 leadLevel;
    u8 partnerLevel;
    u32 pid;

    if (!sCoopBattleActive || trainerNum == TRAINER_SECRET_BASE)
        return;

    /* Ensure every NPC trainer has at least 2 Pokemon in 2v2 Co-op battles.
     * Randomized FireRed SLNET ROMs already expand partySize 1 -> 2 in gTrainers,
     * so this hook serves as a fallback for unrandomized or future-rebuilt ROMs. */
    if (gTrainers[trainerNum].partySize == 1)
    {
        leadSpecies = GetMonData(&party[0], MON_DATA_SPECIES);
        leadLevel = GetMonData(&party[0], MON_DATA_LEVEL);
        if (leadSpecies != SPECIES_NONE && leadSpecies != SPECIES_EGG)
        {
            partnerSpecies = (*(const vu32 *)0x08FFFFF0 == 0x524E4453u && sSharedBattleSeed != 0)
                ? PickDeterministicRandomPartnerSpecies(trainerNum, leadSpecies)
                : SouLinker_PickThematicPartnerSpecies(trainerNum, leadSpecies, leadLevel);
            partnerLevel = (leadLevel > 4) ? (leadLevel - 1) : leadLevel;
            if (partnerLevel < 2)
                partnerLevel = 2;
            pid = GetMonData(&party[0], MON_DATA_PERSONALITY) ^ 0x00A51337;
            /* Deterministic OT_ID_PRESET avoids advancing gRngValue differently */
            CreateMon(&party[1], partnerSpecies, partnerLevel, 12, TRUE, pid, OT_ID_PRESET, 0);
            CalculateEnemyPartyCount();
        }
    }
}

static void SendBattleWaitOpen(u8 battleKind, u16 trainerId)
{
    struct SlNetBattleWaitOpenPkt pkt;
    u32 i;

    pkt.battleKind = battleKind;
    pkt.mapGroup = (u8)gSaveBlock1Ptr->location.mapGroup;
    pkt.mapNum = (u8)gSaveBlock1Ptr->location.mapNum;
    pkt.gender = gSaveBlock2Ptr->playerGender;
    pkt.trainerId = trainerId;
    pkt.wildSpecies[0] = GetMonData(&gEnemyParty[0], MON_DATA_SPECIES);
    pkt.wildSpecies[1] = GetMonData(&gEnemyParty[1], MON_DATA_SPECIES);
    pkt.wildLevel[0] = GetMonData(&gEnemyParty[0], MON_DATA_LEVEL);
    pkt.wildLevel[1] = GetMonData(&gEnemyParty[1], MON_DATA_LEVEL);
    pkt.partyCount = CopyTopThreeParty(pkt.party3);
    pkt.reserved = 0;
    pkt.rngSeed = gRngValue;
    pkt.otId = *(u32 *)gSaveBlock2Ptr->playerTrainerId;
    for (i = 0; i < 8; i++)
        pkt.trainerName[i] = gSaveBlock2Ptr->playerName[i];

    sSharedBattleSeed = pkt.rngSeed;
    SouLinker_SendPacket(SLNET_PKT_BATTLE_WAIT_OPEN, &pkt, sizeof(pkt));
}

static void SendBattleJoin(u16 trainerId)
{
    struct SlNetBattleJoinPkt pkt;
    u32 i;

    pkt.accepted = 1;
    pkt.gender = gSaveBlock2Ptr->playerGender;
    pkt.partyCount = CopyTopThreeParty(pkt.party3);
    pkt.reserved = 0;
    pkt.trainerId = trainerId;
    pkt.reserved2 = 0;
    pkt.otId = *(u32 *)gSaveBlock2Ptr->playerTrainerId;
    for (i = 0; i < 8; i++)
        pkt.trainerName[i] = gSaveBlock2Ptr->playerName[i];

    SouLinker_SendPacket(SLNET_PKT_BATTLE_JOIN, &pkt, sizeof(pkt));
}

static void LaunchCoopTrainerBattleNow(const struct Pokemon *partnerTop3, u8 partnerCount, u32 sharedSeed, bool8 isGuest)
{
    SouLinker_DespawnPartner();
    PrepareMergedCoopParty(partnerTop3, partnerCount, sharedSeed);
    sCoopBattleActive = TRUE;
    sCoopBattleIsGuest = isGuest;
    sCoopBattleIsWild = FALSE;
    sCoopTrainerId = gTrainerBattleOpponent_A;
    SouLinker_SetLocalState(SLNET_STATE_IN_BATTLE, gTrainerBattleOpponent_A);

    /*
     * Clear BATTLE_TYPE_FIRST_BATTLE so Oak's Lab Rival runs full 2v2 with
     * SetControllerToPlayer on both Player Left (P1) and Player Right (P2),
     * while host keeps CB2_EndTrainerBattle so post-battle scripts continue cleanly.
     */
    gBattleTypeFlags = BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE;
    if (isGuest)
        gMain.savedCallback = CB2_EndSouLinkerGuestBattle;
    SouLinker_StartBattleTransition(B_TRANSITION_SLICE);
    IncrementGameStat(GAME_STAT_TOTAL_BATTLES);
    IncrementGameStat(GAME_STAT_TRAINER_BATTLES);
    if (isGuest)
        ScriptContext_Stop();
}

static void LaunchCoopWildBattleNow(const struct Pokemon *partnerTop3, u8 partnerCount, u32 sharedSeed,
                                    u16 species0, u8 level0, u16 species1, u8 level1, bool8 isGuest)
{
    SouLinker_DespawnPartner();
    PrepareMergedCoopParty(partnerTop3, partnerCount, sharedSeed);
    ZeroEnemyPartyMons();
    CreateMon(&gEnemyParty[0], species0 ? species0 : SPECIES_PIDGEY, level0 ? level0 : 3, USE_RANDOM_IVS, FALSE, 0, OT_ID_PLAYER_ID, 0);
    CreateMon(&gEnemyParty[1], species1 ? species1 : (species0 ? species0 : SPECIES_PIDGEY), level1 ? level1 : (level0 ? level0 : 3), USE_RANDOM_IVS, FALSE, 0, OT_ID_PLAYER_ID, 0);
    CalculateEnemyPartyCount();

    sCoopBattleActive = TRUE;
    sCoopBattleIsGuest = isGuest;
    sCoopBattleIsWild = TRUE;
    sCoopTrainerId = 0;
    SouLinker_SetLocalState(SLNET_STATE_IN_BATTLE, 0);

    gBattleTypeFlags = BATTLE_TYPE_DOUBLE;
    if (isGuest)
        gMain.savedCallback = CB2_EndSouLinkerGuestBattle;
    SouLinker_StartBattleTransition(B_TRANSITION_BLUR);
    IncrementGameStat(GAME_STAT_TOTAL_BATTLES);
    IncrementGameStat(GAME_STAT_WILD_BATTLES);
}

bool8 SouLinker_TryStartTrainerWaitMenu(void)
{
    u8 taskId;

    if (!SouLinker_IsPartnerOnline() || sWaitTaskRunning)
        return FALSE;
    /* Allow Oak's Lab First Rival battle (BATTLE_TYPE_FIRST_BATTLE) in Co-op 2v2! */
    if (gBattleTypeFlags & (BATTLE_TYPE_OLD_MAN_TUTORIAL | BATTLE_TYPE_SAFARI | BATTLE_TYPE_POKEDUDE))
        return FALSE;

    sWaitTaskRunning = TRUE;
    LockPlayerFieldControls();
    FreezeObjectEvents();
    StopPlayerAvatar();
    SouLinker_SetLocalState(SLNET_STATE_WAITING_TRAINER, gTrainerBattleOpponent_A);
    SendBattleWaitOpen(SLNET_BATTLE_KIND_TRAINER, gTrainerBattleOpponent_A);
    ShowFieldMessage(sText_CoopWaitTrainer);

    taskId = CreateTask(Task_SouLinkerWaitTrainer, 10);
    gTasks[taskId].data[0] = 0; /* debounce frames */
    return TRUE;
}

static void Task_SouLinkerWaitTrainer(u8 taskId)
{
    u8 pktType;
    u16 pktLen;

    gTasks[taskId].data[0]++;

    while (SouLinker_PopPacket(&pktType, sPktScratch, &pktLen, sizeof(sPktScratch)))
    {
        if (pktType == SLNET_PKT_BATTLE_JOIN && pktLen >= sizeof(struct SlNetBattleJoinPkt))
        {
            const struct SlNetBattleJoinPkt *join = (const struct SlNetBattleJoinPkt *)sPktScratch;
            HideFieldMessageBox();
            sWaitTaskRunning = FALSE;
            DestroyTask(taskId);
            LaunchCoopTrainerBattleNow(join->party3, join->partyCount, sSharedBattleSeed, FALSE);
            return;
        }
        else if (pktType == SLNET_PKT_BATTLE_WAIT_OPEN && pktLen >= sizeof(struct SlNetBattleWaitOpenPkt))
        {
            /* Both players initiated simultaneously: resolve deterministically using Host seed */
            const struct SlNetBattleWaitOpenPkt *other = (const struct SlNetBattleWaitOpenPkt *)sPktScratch;
            u32 seed = (SouLinker_GetLocalSlot() == 0) ? sSharedBattleSeed : other->rngSeed;
            SendBattleJoin(gTrainerBattleOpponent_A);
            HideFieldMessageBox();
            sWaitTaskRunning = FALSE;
            DestroyTask(taskId);
            LaunchCoopTrainerBattleNow(other->party3, other->partyCount, seed, FALSE);
            return;
        }
    }

    if (gTasks[taskId].data[0] < 16)
        return;

    if (JOY_NEW(A_BUTTON) || !SouLinker_IsPartnerOnline())
    {
        /* Start battle SOLO (normal 1v1, original NPC party untouched) */
        u8 reason = 1;
        PlaySE(SE_SELECT);
        SouLinker_SendPacket(SLNET_PKT_BATTLE_CANCEL, &reason, 1);
        SouLinker_SetLocalState(SLNET_STATE_OVERWORLD, 0);
        HideFieldMessageBox();
        sWaitTaskRunning = FALSE;
        DestroyTask(taskId);
        SouLinker_StartBattleTransition(B_TRANSITION_SLICE);
        IncrementGameStat(GAME_STAT_TOTAL_BATTLES);
        IncrementGameStat(GAME_STAT_TRAINER_BATTLES);
        return;
    }

    if (JOY_NEW(B_BUTTON))
    {
        /* Cancel wait menu and return cleanly to overworld */
        u8 reason = 0;
        PlaySE(SE_SELECT);
        SouLinker_SendPacket(SLNET_PKT_BATTLE_CANCEL, &reason, 1);
        SouLinker_SetLocalState(SLNET_STATE_OVERWORLD, 0);
        HideFieldMessageBox();
        sWaitTaskRunning = FALSE;
        DestroyTask(taskId);
        UnfreezeObjectEvents();
        UnlockPlayerFieldControls();
        return;
    }
}

bool8 SouLinker_TryStartWildCoopWait(void)
{
    u8 taskId;
    u16 sp0;
    u8 lv0;

    if (!SouLinker_IsPartnerOnline() || !SouLinker_IsWildDoubleEnabled() || sWaitTaskRunning)
        return FALSE;

    /* Populate second wild Pokemon slot so invite carries both species/levels */
    sp0 = GetMonData(&gEnemyParty[0], MON_DATA_SPECIES);
    lv0 = GetMonData(&gEnemyParty[0], MON_DATA_LEVEL);
    if (GetMonData(&gEnemyParty[1], MON_DATA_SPECIES_OR_EGG) == SPECIES_NONE && sp0 != SPECIES_NONE)
    {
        CreateMon(&gEnemyParty[1], sp0, lv0 > 2 ? lv0 : 2, USE_RANDOM_IVS, FALSE, 0, OT_ID_PLAYER_ID, 0);
    }

    sWaitTaskRunning = TRUE;
    LockPlayerFieldControls();
    FreezeObjectEvents();
    StopPlayerAvatar();
    SouLinker_SetLocalState(SLNET_STATE_WAITING_WILD, 0);
    SendBattleWaitOpen(SLNET_BATTLE_KIND_WILD, 0);
    ShowFieldMessage(sText_CoopWaitWild);

    taskId = CreateTask(Task_SouLinkerWaitWild, 10);
    gTasks[taskId].data[0] = 0;
    return TRUE;
}

static void Task_SouLinkerWaitWild(u8 taskId)
{
    u8 pktType;
    u16 pktLen;

    gTasks[taskId].data[0]++;

    while (SouLinker_PopPacket(&pktType, sPktScratch, &pktLen, sizeof(sPktScratch)))
    {
        if (pktType == SLNET_PKT_BATTLE_JOIN && pktLen >= sizeof(struct SlNetBattleJoinPkt))
        {
            const struct SlNetBattleJoinPkt *join = (const struct SlNetBattleJoinPkt *)sPktScratch;
            u16 sp0 = GetMonData(&gEnemyParty[0], MON_DATA_SPECIES);
            u8 lv0 = GetMonData(&gEnemyParty[0], MON_DATA_LEVEL);
            u16 sp1 = GetMonData(&gEnemyParty[1], MON_DATA_SPECIES);
            u8 lv1 = GetMonData(&gEnemyParty[1], MON_DATA_LEVEL);
            HideFieldMessageBox();
            sWaitTaskRunning = FALSE;
            DestroyTask(taskId);
            LaunchCoopWildBattleNow(join->party3, join->partyCount, sSharedBattleSeed, sp0, lv0, sp1, lv1, FALSE);
            return;
        }
    }

    if (gTasks[taskId].data[0] < 16)
        return;

    if (JOY_NEW(A_BUTTON) || !SouLinker_IsPartnerOnline())
    {
        /* Fight solo 1v1 */
        u8 reason = 1;
        PlaySE(SE_SELECT);
        ZeroMonData(&gEnemyParty[1]);
        SouLinker_SendPacket(SLNET_PKT_BATTLE_CANCEL, &reason, 1);
        SouLinker_SetLocalState(SLNET_STATE_OVERWORLD, 0);
        HideFieldMessageBox();
        sWaitTaskRunning = FALSE;
        DestroyTask(taskId);
        gBattleTypeFlags = 0;
        SouLinker_StartBattleTransition(B_TRANSITION_BLUR);
        IncrementGameStat(GAME_STAT_TOTAL_BATTLES);
        IncrementGameStat(GAME_STAT_WILD_BATTLES);
        return;
    }

    if (JOY_NEW(B_BUTTON))
    {
        u8 reason = 0;
        PlaySE(SE_SELECT);
        SouLinker_SendPacket(SLNET_PKT_BATTLE_CANCEL, &reason, 1);
        SouLinker_SetLocalState(SLNET_STATE_OVERWORLD, 0);
        HideFieldMessageBox();
        sWaitTaskRunning = FALSE;
        DestroyTask(taskId);
        UnfreezeObjectEvents();
        UnlockPlayerFieldControls();
        return;
    }
}

void SouLinker_CheckIncomingBattleInviteInOverworld(void)
{
    u8 pktType;
    u16 pktLen;
    u8 taskId;

    if (sWaitTaskRunning || sInviteTaskRunning || sCoopBattleActive)
        return;

    while (SouLinker_PopPacket(&pktType, sPktScratch, &pktLen, sizeof(sPktScratch)))
    {
        if (pktType == SLNET_PKT_SETTINGS_SYNC && pktLen >= sizeof(struct SlNetSettingsPkt))
        {
            const struct SlNetSettingsPkt *setPkt = (const struct SlNetSettingsPkt *)sPktScratch;
            SouLinker_SetWildDoubleEnabled(setPkt->wildDoubleEnabled ? TRUE : FALSE, FALSE);
        }
        else if (pktType == SLNET_PKT_BATTLE_END && pktLen >= sizeof(struct SlNetBattleEndPkt))
        {
            const struct SlNetBattleEndPkt *endPkt = (const struct SlNetBattleEndPkt *)sPktScratch;
            if (endPkt->defeatedFlag != 0)
                FlagSet(endPkt->defeatedFlag);
        }
        else if (pktType == SLNET_PKT_BATTLE_WAIT_OPEN && pktLen >= sizeof(struct SlNetBattleWaitOpenPkt))
        {
            sPendingInvite = *(const struct SlNetBattleWaitOpenPkt *)sPktScratch;
            sHasPendingInvite = TRUE;
            sInviteTaskRunning = TRUE;
            LockPlayerFieldControls();
            FreezeObjectEvents();
            StopPlayerAvatar();
            ShowFieldMessage(
                sPendingInvite.battleKind == SLNET_BATTLE_KIND_WILD
                    ? sText_CoopInviteWild
                    : sText_CoopInviteTrainer
            );
            taskId = CreateTask(Task_SouLinkerIncomingInvite, 10);
            gTasks[taskId].data[0] = 0;
            return;
        }
    }
}

static void Task_SouLinkerIncomingInvite(u8 taskId)
{
    u8 pktType;
    u16 pktLen;

    gTasks[taskId].data[0]++;

    while (SouLinker_PopPacket(&pktType, sPktScratch, &pktLen, sizeof(sPktScratch)))
    {
        if (pktType == SLNET_PKT_BATTLE_CANCEL)
        {
            HideFieldMessageBox();
            sInviteTaskRunning = FALSE;
            sHasPendingInvite = FALSE;
            DestroyTask(taskId);
            UnfreezeObjectEvents();
            UnlockPlayerFieldControls();
            return;
        }
    }

    if (gTasks[taskId].data[0] < 10)
        return;

    if (JOY_NEW(A_BUTTON) && sHasPendingInvite)
    {
        PlaySE(SE_SELECT);
        SendBattleJoin(sPendingInvite.trainerId);
        HideFieldMessageBox();
        sInviteTaskRunning = FALSE;
        sHasPendingInvite = FALSE;
        DestroyTask(taskId);
        if (sPendingInvite.battleKind == SLNET_BATTLE_KIND_WILD)
        {
            LaunchCoopWildBattleNow(
                sPendingInvite.party3,
                sPendingInvite.partyCount,
                sPendingInvite.rngSeed,
                sPendingInvite.wildSpecies[0],
                sPendingInvite.wildLevel[0],
                sPendingInvite.wildSpecies[1],
                sPendingInvite.wildLevel[1],
                TRUE
            );
        }
        else
        {
            gTrainerBattleOpponent_A = sPendingInvite.trainerId;
            LaunchCoopTrainerBattleNow(
                sPendingInvite.party3,
                sPendingInvite.partyCount,
                sPendingInvite.rngSeed,
                TRUE
            );
        }
        return;
    }

    if (JOY_NEW(B_BUTTON) || !SouLinker_IsPartnerOnline())
    {
        PlaySE(SE_SELECT);
        HideFieldMessageBox();
        sInviteTaskRunning = FALSE;
        sHasPendingInvite = FALSE;
        DestroyTask(taskId);
        UnfreezeObjectEvents();
        UnlockPlayerFieldControls();
        return;
    }
}

void SouLinker_SendLocalBattleChoice(u8 battlerId, u8 kind, u16 valueA, u16 valueB)
{
    struct SlNetBattleActionPkt pkt;

    if (!sCoopBattleActive || sCoopPartnerDisconnected)
        return;

    pkt.turnSeq = ++sBattleTurnSeq;
    pkt.battlerId = battlerId;
    pkt.kind = kind;
    pkt.valueA = valueA;
    pkt.valueB = valueB;
    SouLinker_SendPacket(SLNET_PKT_BATTLE_ACTION, &pkt, sizeof(pkt));
}

static void PumpBattlePackets(void)
{
    u8 pktType;
    u16 pktLen;
    u32 i;

    while (SouLinker_PopPacket(&pktType, sPktScratch, &pktLen, sizeof(sPktScratch)))
    {
        if (pktType == SLNET_PKT_BATTLE_ACTION && pktLen >= sizeof(struct SlNetBattleActionPkt))
        {
            const struct SlNetBattleActionPkt *act = (const struct SlNetBattleActionPkt *)sPktScratch;
            for (i = 0; i < SLNET_ACTION_QUEUE_CAP; i++)
            {
                if (!sPartnerChoices[i].used)
                {
                    sPartnerChoices[i].used = TRUE;
                    sPartnerChoices[i].battlerId = act->battlerId;
                    sPartnerChoices[i].kind = act->kind;
                    sPartnerChoices[i].valueA = act->valueA;
                    sPartnerChoices[i].valueB = act->valueB;
                    break;
                }
            }
        }
    }
}

bool8 SouLinker_TryConsumePartnerBattleChoice(u8 battlerId, u8 kind, u16 *outValueA, u16 *outValueB)
{
    u32 i;

    PumpBattlePackets();
    for (i = 0; i < SLNET_ACTION_QUEUE_CAP; i++)
    {
        if (sPartnerChoices[i].used
         && sPartnerChoices[i].battlerId == battlerId
         && sPartnerChoices[i].kind == kind)
        {
            if (outValueA != NULL)
                *outValueA = sPartnerChoices[i].valueA;
            if (outValueB != NULL)
                *outValueB = sPartnerChoices[i].valueB;
            sPartnerChoices[i].used = FALSE;
            return TRUE;
        }
    }
    return FALSE;
}
