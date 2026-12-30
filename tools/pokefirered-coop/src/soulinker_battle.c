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
static EWRAM_DATA u16 sCoopTrainerId = 0;
static EWRAM_DATA u8 sLocalUsedPartyCount = 0;
static EWRAM_DATA u16 sBattleTurnSeq = 0;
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

bool8 SouLinker_IsRemoteBattler(u8 battlerId)
{
    if (!sCoopBattleActive)
        return FALSE;
    if (SouLinker_GetLocalSlot() == 0)
        return (battlerId == 2);
    return (battlerId == 0);
}

bool8 SouLinker_IsLocalCoopBattler(u8 battlerId)
{
    if (!sCoopBattleActive)
        return FALSE;
    if (SouLinker_GetLocalSlot() == 0)
        return (battlerId == 0);
    return (battlerId == 2);
}

u8 SouLinker_GetLocalPartyStart(void)
{
    return (SouLinker_GetLocalSlot() == 0) ? 0 : 3;
}

u8 SouLinker_GetLocalPartyEnd(void)
{
    return (SouLinker_GetLocalSlot() == 0) ? 2 : 5;
}

void SouLinker_ResetBattleState(void)
{
    u32 i;
    sCoopBattleActive = FALSE;
    sCoopBattleIsGuest = FALSE;
    sCoopBattleIsWild = FALSE;
    sCoopTrainerId = 0;
    sLocalUsedPartyCount = 0;
    sBattleTurnSeq = 0;
    sWaitTaskRunning = FALSE;
    sInviteTaskRunning = FALSE;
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
    struct Pokemon localTop3[3];
    u8 localCount = CopyTopThreeParty(localTop3);
    u8 localSlot = SouLinker_GetLocalSlot();

    for (i = 0; i < PARTY_SIZE; i++)
        sLocalPartyBackup[i] = gPlayerParty[i];

    sLocalUsedPartyCount = localCount;
    ZeroPlayerPartyMons();

    if (localSlot == 0)
    {
        for (i = 0; i < 3 && i < localCount; i++)
            gPlayerParty[i] = localTop3[i];
        for (i = 0; i < 3 && i < partnerCount; i++)
            gPlayerParty[3 + i] = partnerTop3[i];
    }
    else
    {
        for (i = 0; i < 3 && i < partnerCount; i++)
            gPlayerParty[i] = partnerTop3[i];
        for (i = 0; i < 3 && i < localCount; i++)
            gPlayerParty[3 + i] = localTop3[i];
    }

    CalculatePlayerPartyCount();
    gRngValue = sharedSeed;
    sSharedBattleSeed = sharedSeed;
    sBattleTurnSeq = 0;
    for (i = 0; i < SLNET_ACTION_QUEUE_CAP; i++)
        sPartnerChoices[i].used = FALSE;
}

void SouLinker_OnBattleEndRestoreParty(void)
{
    u32 i;
    u8 localStart;
    struct SlNetBattleEndPkt endPkt;

    if (!sCoopBattleActive)
        return;

    localStart = SouLinker_GetLocalPartyStart();
    for (i = 0; i < 3 && i < sLocalUsedPartyCount; i++)
    {
        if (GetMonData(&gPlayerParty[localStart + i], MON_DATA_SPECIES_OR_EGG) != SPECIES_NONE)
            sLocalPartyBackup[i] = gPlayerParty[localStart + i];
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

void SouLinker_OnCreateNpcTrainerParty(struct Pokemon *party, u16 trainerNum)
{
    u16 species;
    u8 level;
    u32 pid;

    if (!sCoopBattleActive || trainerNum == TRAINER_SECRET_BASE)
        return;

    /* Ensure every NPC trainer has at least 2 Pokemon for full 2v2 Co-op battles */
    if (gTrainers[trainerNum].partySize == 1)
    {
        species = GetMonData(&party[0], MON_DATA_SPECIES);
        level = GetMonData(&party[0], MON_DATA_LEVEL);
        if (species != SPECIES_NONE && species != SPECIES_EGG)
        {
            pid = GetMonData(&party[0], MON_DATA_PERSONALITY) ^ 0x00010101;
            CreateMon(&party[1], species, level, 12, TRUE, pid, OT_ID_RANDOM_NO_SHINY, 0);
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

    gBattleTypeFlags = BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE;
    if (isGuest)
        gMain.savedCallback = CB2_EndSouLinkerGuestBattle;
    SouLinker_StartBattleTransition(B_TRANSITION_SLICE);
    IncrementGameStat(GAME_STAT_TOTAL_BATTLES);
    IncrementGameStat(GAME_STAT_TRAINER_BATTLES);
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
    if (gBattleTypeFlags & (BATTLE_TYPE_FIRST_BATTLE | BATTLE_TYPE_OLD_MAN_TUTORIAL | BATTLE_TYPE_SAFARI | BATTLE_TYPE_POKEDUDE))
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

    if (JOY_NEW(A_BUTTON))
    {
        /* Start battle SOLO */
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
        ScriptContext_Stop();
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
        ScriptContext_Stop();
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

    if (JOY_NEW(A_BUTTON))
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

    if (JOY_NEW(B_BUTTON))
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

    if (!sCoopBattleActive)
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
