local widget = widget ---@type Widget

--[[
Micro Radar Jump — companion widget for Replay Radar's Micro Radar.

When a replay is opened through micro-radar-launcher (the "Watch in BAR" button on
replay.briansonderen.com), the launcher writes LuaUI/Config/micro_radar_target.lua
describing which unit to watch. This widget then:

  1. checks that the replay being played is the one the target was written for,
  2. fast-forwards with the engine's `skip f<frame>` command (no rendering while skipping),
  3. selects the unit and locks the camera onto it (`track on <unitID>`),
  4. pauses (optional) so you can set up your camera/recording, and shows a banner.

Unit IDs are deterministic in replays, so the ID Replay Radar recorded from gex is the
same unit here. Each target is used once (its token is remembered in springsettings),
so re-opening the replay later from BAR's own replay list plays normally.

Install: copy into <BAR data dir>/LuaUI/Widgets/ (the launcher's `install` does this).
User widgets are always allowed in replays.
]]

function widget:GetInfo()
	return {
		name = "Micro Radar Jump",
		desc = "Fast-forwards a replay opened from Replay Radar's Micro Radar to the chosen unit and follows it",
		author = "Replay Radar",
		date = "2026-12",
		license = "GNU GPL v2",
		layer = 0,
		enabled = true,
	}
end

local TARGET_FILE = "LuaUI/Config/micro_radar_target.lua"
local CONSUMED_KEY = "MicroRadarConsumedToken"
local START_DELAY = 1.0 -- seconds after load before skipping, so the demo server is ready
local RETRY_AFTER = 20 -- seconds without reaching the target before re-sending the skip once
local WAIT_FOR_UNIT = 30 * 30 -- frames to wait for the unit to appear after arriving
local BANNER_SECONDS = 15

local spEcho = Spring.Echo
local spGetGameFrame = Spring.GetGameFrame
local spSendCommands = Spring.SendCommands
local spValidUnitID = Spring.ValidUnitID

local target
local state -- "pending" | "skipping" | "waitingForUnit" | "done"
local clock = 0
local skipSentAt
local retried = false
local arrivedFrame
local bannerUntil
local bannerLines = {}
local font
local vsx, vsy = Spring.GetViewGeometry()

local function log(msg)
	spEcho("[Micro Radar] " .. msg)
end

-- Game.demoPlayName is already extension-less ("..._2026.09.03"), and replay names
-- end in dotted engine versions, so only a real demo extension may be stripped.
local function stem(name)
	if not name then
		return nil
	end
	name = tostring(name):gsub("^.*[/\\]", ""):lower()
	return (name:gsub("%.sdfz$", ""):gsub("%.sdf$", ""))
end

local function hexOnly(s)
	return s and tostring(s):lower():gsub("[^0-9a-f]", "") or nil
end

local function loadTarget()
	local src = VFS.LoadFile(TARGET_FILE, VFS.RAW)
	if not src or src == "" then
		return nil
	end
	local chunk, err = loadstring(src, "micro_radar_target")
	if not chunk then
		log("ignoring unreadable target file: " .. tostring(err))
		return nil
	end
	setfenv(chunk, {}) -- data only, no access to the widget environment
	local ok, t = pcall(chunk)
	if not ok or type(t) ~= "table" or type(t.unitID) ~= "number" or type(t.frame) ~= "number" then
		log("ignoring malformed target file")
		return nil
	end
	return t
end

local function isThisReplay(t)
	if t.demoFile and Game.demoPlayName and stem(Game.demoPlayName) == stem(t.demoFile) then
		return true
	end
	local gameID = Game.gameID or Spring.GetGameRulesParam("GameID")
	return t.gameID ~= nil and gameID ~= nil and hexOnly(gameID) == hexOnly(t.gameID)
end

local function showBanner(lines)
	bannerLines = lines
	bannerUntil = clock + BANNER_SECONDS
	for _, line in ipairs(lines) do
		log(line)
	end
end

local function sendSkip()
	-- `skip f<frame>` jumps to an absolute sim frame; the engine simulates without
	-- drawing until it gets there (and starts the game if it's still in the pregame).
	spSendCommands("skip f" .. math.max(1, math.floor(target.frame)))
	skipSentAt = clock
end

local function follow()
	local unitID = target.unitID
	Spring.SelectUnitArray({ unitID })
	spSendCommands("track on " .. unitID)
	local x, y, z = Spring.GetUnitPosition(unitID)
	if x then
		Spring.SetCameraTarget(x, y, z, 0.5)
	end
	if target.pause ~= false then
		spSendCommands("pause 1")
	end
	showBanner({
		"Following " .. (target.label or ("unit #" .. unitID)),
		(target.note or "") .. (target.pause ~= false and "  ·  paused, press Pause to start" or ""),
	})
	state = "done"
end

function widget:Initialize()
	if not Spring.IsReplay() then
		widgetHandler:RemoveWidget()
		return
	end
	local t = loadTarget()
	if not t then
		widgetHandler:RemoveWidget()
		return
	end
	if not isThisReplay(t) then
		-- Some other replay: stay out of the way.
		log(string.format("standing by: target is for %s, this replay is %s (gameID %s)",
			tostring(t.demoFile), tostring(Game.demoPlayName), tostring(Game.gameID or Spring.GetGameRulesParam("GameID"))))
		widgetHandler:RemoveWidget()
		return
	end
	if t.token and Spring.GetConfigString(CONSUMED_KEY, "") == t.token then
		log("target already used, playing this replay normally")
		widgetHandler:RemoveWidget()
		return
	end
	target = t
	state = "pending"
	if WG.fonts then
		font = WG.fonts.getFont(2, 1.6)
	end
	log(string.format("target unit #%d, jumping to frame %d", t.unitID, t.frame))
end

function widget:ViewResize()
	vsx, vsy = Spring.GetViewGeometry()
end

function widget:Update(dt)
	clock = clock + dt
	if state == "pending" then
		if clock >= START_DELAY then
			-- Mark as used before skipping, so a crash or quit mid-skip can't loop.
			if target.token then
				Spring.SetConfigString(CONSUMED_KEY, target.token)
			end
			if spGetGameFrame() < target.frame then
				sendSkip()
				state = "skipping"
			else
				state = "waitingForUnit"
				arrivedFrame = spGetGameFrame()
			end
		end
	elseif state == "skipping" then
		if spGetGameFrame() >= target.frame - 1 then
			state = "waitingForUnit"
			arrivedFrame = spGetGameFrame()
		elseif not retried and clock - skipSentAt > RETRY_AFTER and spGetGameFrame() < 2 then
			-- The very first skip can be swallowed if sent before the demo server is ready.
			retried = true
			log("skip didn't start, retrying")
			sendSkip()
		end
	elseif state == "waitingForUnit" then
		if spValidUnitID(target.unitID) then
			follow()
		elseif spGetGameFrame() - arrivedFrame > WAIT_FOR_UNIT then
			showBanner({ "Unit #" .. target.unitID .. " never appeared, it may have been built later than expected" })
			state = "done"
		end
	elseif state == "done" and bannerUntil and clock > bannerUntil then
		bannerUntil = nil
		widgetHandler:RemoveWidget()
	end
end

function widget:DrawScreen()
	if not bannerUntil or #bannerLines == 0 then
		return
	end
	local size = math.max(14, math.floor(vsy * 0.018))
	local x = math.floor(vsx * 0.5)
	local y = math.floor(vsy * 0.78)
	if font then
		font:Begin()
		font:SetTextColor(0.31, 0.82, 0.65, 1)
		font:SetOutlineColor(0, 0, 0, 0.8)
		for i, line in ipairs(bannerLines) do
			font:Print(line, x, y - (i - 1) * size * 1.4, size, "cvo")
		end
		font:End()
	else
		for i, line in ipairs(bannerLines) do
			gl.Text(line, x, y - (i - 1) * size * 1.4, size, "cvo")
		end
	end
end
