-- SouLinker SLNET v1 LAN Bridge for mGBA Desktop (0.10+ / 0.11+)
--
-- Allows 2 players to play the Pokémon FireRed Co-op (SLNET) ROM directly over
-- LAN (or Radmin/ZeroTier) with ZERO hardware SIO lockstep and locked 60 FPS!
--
-- Usage in mGBA Desktop -> Tools -> Scripting -> Load Script:
--   Player 1 (Host): set MODE = "host"  (listens on PORT 47777)
--   Player 2 (Guest): set MODE = "guest" and HOST_IP = "<Host LAN IP>"

local MODE = "host"          -- "host" or "guest"
local HOST_IP = "127.0.0.1"  -- Host LAN IP when MODE == "guest"
local PORT = 47777

local EWRAM_BASE = 0x02000000
local EWRAM_SIZE = 0x40000
local SLNET_RING_SIZE = 1024
local SLNET_RING_MASK = SLNET_RING_SIZE - 1

local OFF_CONNECTED = 0x00A
local OFF_LOCAL_SLOT = 0x00B
local OFF_PARTNER_ONLINE = 0x00C
local OFF_PARTNER_COUNT = 0x00D
local OFF_TX_HEAD = 0x018
local OFF_TX_TAIL = 0x01A
local OFF_RX_HEAD = 0x01C
local OFF_RX_TAIL = 0x01E
local OFF_LOCAL_POSE = 0x020
local OFF_PARTNER_POSE = 0x030
local OFF_TX_BUF = 0x040
local OFF_RX_BUF = 0x440

local mailboxAddr = nil
local serverSock = nil
local peerSock = nil
local rxStream = ""
local lastLocalSeq = -1
local scanCooldown = 0

local function findMailbox()
  if mailboxAddr then
    local m = emu:readRange(mailboxAddr, 8)
    if m == "SLNET001" then return mailboxAddr end
    mailboxAddr = nil
  end
  local ewram = emu:readRange(EWRAM_BASE, EWRAM_SIZE)
  local pos = string.find(ewram, "SLNET001", 1, true)
  if pos then
    mailboxAddr = EWRAM_BASE + (pos - 1)
    console:log(string.format("[SLNET LAN] Mailbox encontrada em 0x%08X", mailboxAddr))
    return mailboxAddr
  end
  return nil
end

local function writeHeaderStatus(connected, partnerOnline)
  if not mailboxAddr then return end
  emu:write8(mailboxAddr + OFF_CONNECTED, connected and 1 or 0)
  emu:write8(mailboxAddr + OFF_LOCAL_SLOT, (MODE == "host") and 0 or 1)
  emu:write8(mailboxAddr + OFF_PARTNER_ONLINE, partnerOnline and 1 or 0)
  emu:write8(mailboxAddr + OFF_PARTNER_COUNT, partnerOnline and 1 or 0)
end

local function pushRxPacket(framed)
  if not mailboxAddr or #framed < 4 then return false end
  local head = emu:read16(mailboxAddr + OFF_RX_HEAD) & SLNET_RING_MASK
  local tail = emu:read16(mailboxAddr + OFF_RX_TAIL) & SLNET_RING_MASK
  local used = (head - tail) & SLNET_RING_MASK
  local freeSpace = SLNET_RING_SIZE - 1 - used
  if freeSpace < #framed then return false end

  for i = 1, #framed do
    emu:write8(mailboxAddr + OFF_RX_BUF + ((head + i - 1) & SLNET_RING_MASK), string.byte(framed, i))
  end
  emu:write16(mailboxAddr + OFF_RX_HEAD, (head + #framed) & SLNET_RING_MASK)
  return true
end

local function sendWireMsg(tag, payload)
  if not peerSock then return end
  local len = #payload
  local hdr = string.char(tag, len & 0xFF, (len >> 8) & 0xFF)
  peerSock:send(hdr .. payload)
end

local function drainTxRing()
  if not mailboxAddr or not peerSock then return end
  for _ = 1, 16 do
    local head = emu:read16(mailboxAddr + OFF_TX_HEAD) & SLNET_RING_MASK
    local tail = emu:read16(mailboxAddr + OFF_TX_TAIL) & SLNET_RING_MASK
    local avail = (head - tail) & SLNET_RING_MASK
    if avail < 4 then break end

    local b0 = emu:read8(mailboxAddr + OFF_TX_BUF + tail)
    local b1 = emu:read8(mailboxAddr + OFF_TX_BUF + ((tail + 1) & SLNET_RING_MASK))
    local b2 = emu:read8(mailboxAddr + OFF_TX_BUF + ((tail + 2) & SLNET_RING_MASK))
    local b3 = emu:read8(mailboxAddr + OFF_TX_BUF + ((tail + 3) & SLNET_RING_MASK))
    local payloadLen = b2 + (b3 << 8)
    local totalLen = 4 + payloadLen
    if payloadLen > 512 or avail < totalLen then break end

    local bytes = { string.char(b0, b1, b2, b3) }
    for i = 4, totalLen - 1 do
      bytes[#bytes + 1] = string.char(emu:read8(mailboxAddr + OFF_TX_BUF + ((tail + i) & SLNET_RING_MASK)))
    end
    emu:write16(mailboxAddr + OFF_TX_TAIL, (tail + totalLen) & SLNET_RING_MASK)
    sendWireMsg(2, table.concat(bytes))
  end
end

local function onPeerReceived()
  if not peerSock then return end
  while true do
    local chunk, err = peerSock:receive(4096)
    if chunk and #chunk > 0 then
      rxStream = rxStream .. chunk
    else
      if err and err ~= socket.ERRORS.AGAIN then
        console:log("[SLNET LAN] Parceiro desconectado.")
        peerSock = nil
        rxStream = ""
      end
      break
    end
  end

  while #rxStream >= 3 do
    local tag = string.byte(rxStream, 1)
    local len = string.byte(rxStream, 2) + (string.byte(rxStream, 3) << 8)
    if #rxStream < 3 + len then break end
    local body = string.sub(rxStream, 4, 3 + len)
    rxStream = string.sub(rxStream, 4 + len)

    if tag == 1 and len == 16 and mailboxAddr then
      for i = 1, 16 do
        emu:write8(mailboxAddr + OFF_PARTNER_POSE + (i - 1), string.byte(body, i))
      end
    elseif tag == 2 then
      pushRxPacket(body)
    end
  end
end

local function initNetwork()
  if MODE == "host" then
    serverSock = socket.bind(nil, PORT)
    if serverSock then
      serverSock:listen()
      serverSock:add("received", function()
        local client = serverSock:accept()
        if client then
          peerSock = client
          rxStream = ""
          peerSock:add("received", onPeerReceived)
          console:log("[SLNET LAN] Parceiro conectado ao Host!")
        end
      end)
      console:log("[SLNET LAN] Host aguardando parceiro na porta " .. PORT)
    end
  else
    peerSock = socket.connect(HOST_IP, PORT)
    if peerSock then
      peerSock:add("received", onPeerReceived)
      console:log("[SLNET LAN] Conectado ao Host " .. HOST_IP .. ":" .. PORT)
    end
  end
end

local function onFrame()
  if not mailboxAddr then
    if scanCooldown > 0 then
      scanCooldown = scanCooldown - 1
      return
    end
    scanCooldown = 30
    if not findMailbox() then return end
  end

  local online = peerSock ~= nil
  writeHeaderStatus(true, online)
  if not online then return end

  local pose = emu:readRange(mailboxAddr + OFF_LOCAL_POSE, 16)
  if #pose == 16 then
    local seq = string.byte(pose, 13) + (string.byte(pose, 14) << 8)
    if seq ~= lastLocalSeq then
      lastLocalSeq = seq
      sendWireMsg(1, pose)
    end
  end

  drainTxRing()
end

initNetwork()
callbacks:add("frame", onFrame)
