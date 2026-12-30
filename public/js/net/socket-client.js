export class SoulLinkSocketClient {
  constructor(handlers) {
    this.handlers = handlers;
    this.ws = null;
    this.connected = false;
    this.lastJoinPayload = null;
    this._reconnectTimer = null;
  }

  connect() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
      return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}`;
    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      this.connected = true;
      if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(true);
      if (this.lastJoinPayload) {
        this.send(this.lastJoinPayload);
      }
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'ROOM_STATE' && this.handlers.onRoomState) {
          this.handlers.onRoomState(msg.room, msg.event);
        } else if (msg.type === 'PARTNER_POS' && this.handlers.onPartnerPos) {
          this.handlers.onPartnerPos(msg);
        } else if (msg.type === 'PARTNER_LEFT' && this.handlers.onPartnerLeft) {
          this.handlers.onPartnerLeft(msg);
        } else if (msg.type === 'ENFORCE_NICKNAME' && this.handlers.onEnforceNickname) {
          this.handlers.onEnforceNickname(msg);
        } else if (msg.type === 'MANDATORY_RELEASE' && this.handlers.onMandatoryRelease) {
          this.handlers.onMandatoryRelease(msg);
        } else if (msg.type === 'AUTH_REQUIRED' && this.handlers.onAuthRequired) {
          this.handlers.onAuthRequired(msg.message);
        } else if (msg.type === 'PLAYER_SCREEN' && this.handlers.onPlayerScreen) {
          this.handlers.onPlayerScreen(msg);
        } else if (msg.type === 'PLAYER_SCREEN_OFF' && this.handlers.onPlayerScreenOff) {
          this.handlers.onPlayerScreenOff(msg);
        } else if (msg.type === 'ROOM_DELETED' && this.handlers.onRoomDeleted) {
          this.handlers.onRoomDeleted(msg);
        } else if (msg.type === 'MY_ROOMS_LIST' && this.handlers.onMyRoomsList) {
          this.handlers.onMyRoomsList(Array.isArray(msg.rooms) ? msg.rooms : []);
        } else if (msg.type === 'COOP_FRAME' && this.handlers.onCoopFrame) {
          this.handlers.onCoopFrame(msg);
        } else if (msg.type === 'COOP_STREAM_ENDED' && this.handlers.onCoopStreamEnded) {
          this.handlers.onCoopStreamEnded(msg);
        } else if (msg.type === 'COOP_REMOTE_INPUT' && this.handlers.onCoopRemoteInput) {
          this.handlers.onCoopRemoteInput(msg);
        } else if (msg.type === 'COOP_REMOTE_TOUCH' && this.handlers.onCoopRemoteTouch) {
          this.handlers.onCoopRemoteTouch(msg);
        } else if (msg.type === 'COOP_RELEASE_ALL' && this.handlers.onCoopReleaseAll) {
          this.handlers.onCoopReleaseAll(msg);
        } else if (msg.type === 'PARTNER_PARTY_SYNC' && this.handlers.onPartnerPartySync) {
          this.handlers.onPartnerPartySync(msg);
        } else if (msg.type === 'COOP_STORY_PROGRESS' && this.handlers.onCoopStoryProgress) {
          this.handlers.onCoopStoryProgress(msg);
        } else if (msg.type === 'COOP_BATTLE_ARMED' && this.handlers.onCoopBattleArmed) {
          this.handlers.onCoopBattleArmed(msg);
        } else if (msg.type === 'COOP_BATTLE_STARTED' && this.handlers.onCoopBattleStarted) {
          this.handlers.onCoopBattleStarted(msg);
        } else if (msg.type === 'COOP_BATTLE_TURN_UPDATE' && this.handlers.onCoopBattleTurnUpdate) {
          this.handlers.onCoopBattleTurnUpdate(msg);
        } else if (msg.type === 'COOP_BATTLE_FRAME' && this.handlers.onCoopBattleFrame) {
          this.handlers.onCoopBattleFrame(msg);
        } else if (msg.type === 'COOP_BATTLE_REMOTE_INPUT' && this.handlers.onCoopBattleRemoteInput) {
          this.handlers.onCoopBattleRemoteInput(msg);
        } else if (msg.type === 'COOP_BATTLE_SYNC_BACK' && this.handlers.onCoopBattleSyncBack) {
          this.handlers.onCoopBattleSyncBack(msg);
        } else if (msg.type === 'LINK_SESSION_START' && this.handlers.onLinkSessionStart) {
          this.handlers.onLinkSessionStart(msg);
        } else if (msg.type === 'LINK_CORE_GO' && this.handlers.onLinkCoreGo) {
          this.handlers.onLinkCoreGo(msg);
        } else if (msg.type === 'LINK_SESSION_ENDED' && this.handlers.onLinkSessionEnded) {
          this.handlers.onLinkSessionEnded(msg);
        } else if (msg.type === 'LINK_REMOTE_INPUT' && this.handlers.onLinkRemoteInput) {
          this.handlers.onLinkRemoteInput(msg);
        } else if (msg.type === 'LINK_REMOTE_INPUT_FRAME' && this.handlers.onLinkRemoteInputFrame) {
          this.handlers.onLinkRemoteInputFrame(msg);
        } else if (msg.type === 'LINK_REMOTE_FRAME_SYNC' && this.handlers.onLinkRemoteFrameSync) {
          this.handlers.onLinkRemoteFrameSync(msg);
        } else if (msg.type === 'LINK4_HOST_START' && this.handlers.onLink4HostStart) {
          this.handlers.onLink4HostStart(msg);
        } else if (msg.type === 'LINK4_GUEST_JOINED' && this.handlers.onLink4GuestJoined) {
          this.handlers.onLink4GuestJoined(msg);
        } else if (msg.type === 'LINK4_SESSION_ENDED' && this.handlers.onLink4SessionEnded) {
          this.handlers.onLink4SessionEnded(msg);
        } else if (msg.type === 'LINK4_GUEST_LEFT' && this.handlers.onLink4GuestLeft) {
          this.handlers.onLink4GuestLeft(msg);
        } else if (msg.type === 'LINK4_RTC_OFFER' && this.handlers.onLink4RtcOffer) {
          this.handlers.onLink4RtcOffer(msg);
        } else if (msg.type === 'LINK4_RTC_ANSWER' && this.handlers.onLink4RtcAnswer) {
          this.handlers.onLink4RtcAnswer(msg);
        } else if (msg.type === 'LINK4_RTC_ICE' && this.handlers.onLink4RtcIce) {
          this.handlers.onLink4RtcIce(msg);
        } else if (msg.type === 'LINK4_REMOTE_INPUT' && this.handlers.onLink4RemoteInput) {
          this.handlers.onLink4RemoteInput(msg);
        } else if (msg.type === 'LINK4_FRAME' && this.handlers.onLink4Frame) {
          this.handlers.onLink4Frame(msg);
        } else if (msg.type === 'LINK4_SAVE_RECEIVED' && this.handlers.onLink4SaveReceived) {
          this.handlers.onLink4SaveReceived(msg);
        } else if (msg.type === 'SLNET_POSE' && this.handlers.onSlNetPose) {
          this.handlers.onSlNetPose(msg);
        } else if (msg.type === 'SLNET_PKT' && this.handlers.onSlNetPkt) {
          this.handlers.onSlNetPkt(msg);
        } else if (msg.type === 'ERROR' && this.handlers.onError) {
          if (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'BAD_PASSWORD' || msg.code === 'ROOM_CODE_REQUIRED') {
            this.lastJoinPayload = null;
          }
          this.handlers.onError(msg.message, msg.code);
        }
      } catch (err) {
        console.error('[WS] Erro ao processar mensagem:', err);
      }
    };

    this.ws.onclose = () => {
      this.connected = false;
      if (this.handlers.onConnectionChange) this.handlers.onConnectionChange(false);
      if (!this._reconnectTimer) {
        this._reconnectTimer = setTimeout(() => {
          this._reconnectTimer = null;
          this.connect();
        }, 2500);
      }
    };
  }

  getBufferedAmount() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.ws.bufferedAmount || 0;
    }
    return 0;
  }

  send(payload) {
    if (payload.type === 'JOIN_ROOM' && payload.mode !== 'create') {
      this.lastJoinPayload = payload;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }
}
