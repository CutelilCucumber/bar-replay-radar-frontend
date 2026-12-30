local widget = widget ---@type Widget

--[[
Micro Radar Jump — companion widget for Replay Radar's Micro Radar.

1) Jump: when a replay is opened through micro-radar-launcher (the "Watch in BAR" button
   on replay.briansonderen.com), the launcher writes LuaUI/Config/micro_radar_target.lua
   describing which unit to watch. This widget checks it's the right replay, fast-forwards
   with the engine's `skip f<frame>`, selects the unit, starts the chase cam and pauses.
   Each target is used once (its token is remembered), so re-opening the replay later from
   BAR's own replay list plays normally.

2) Chase cam (any replay, or while spectating): a third-person camera behind the unit that
   turns toward what the unit is doing, in priority order:
     - what its weapons are shooting at (also auto-targeting, not just attack orders)
     - its current order's target or destination (move, fight, attack, repair, build...)
     - the direction it's travelling
     - the direction it's facing
   Ctrl+F toggles it on the selected unit; mouse wheel = distance, Shift+wheel = height.
   The engine's own first-person tracking only follows the unit's body heading, which
   for turreted units never points at what they're shooting.

Unit IDs are deterministic in replays, so the ID Replay Radar recorded from gex is the
same unit here.

Install: copy into <BAR data dir>/LuaUI/Widgets/ (the launcher's `install` does this).
User widgets are always allowed in replays.
]]

function widget:GetInfo()
	return {
		name = "Micro Radar Jump",
		desc = "Replay Radar Micro Radar: jumps to a unit's moment in a replay, plus a third-person chase cam (Ctrl+F) that faces what the unit is doing",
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
local BANNER_SECONDS = 12
local CHASE_ACTION = "micro_radar_chase"
local CHASE_KEY = "Ctrl+sc_f"

local spEcho = Spring.Echo
local spGetGameFrame = Spring.GetGameFrame
local spSendCommands = Spring.SendCommands
local spValidUnitID = Spring.ValidUnitID
local spGetUnitPosition = Spring.GetUnitPosition
local spGetUnitDefID = Spring.GetUnitDefID
local spGetGroundHeight = Spring.GetGroundHeight
local mathSqrt, mathMax, mathMin, mathExp, mathAcos, mathAtan2 = math.sqrt, math.max, math.min, math.exp, math.acos, math.atan2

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
local keyBound = false

-- persisted (GetConfigData / SetConfigData)
local settings = { distance = 1.0, height = 1.0 }

local chase -- active chase-cam state, or nil

local function log(msg)
	spEcho("[Micro Radar] " .. msg)
end

local function showBanner(lines, seconds)
	bannerLines = lines
	bannerUntil = clock + (seconds or BANNER_SECONDS)
	for _, line in ipairs(lines) do
		if line ~= "" then
			log(line)
		end
	end
end

local function unitLabel(unitID)
	local def = UnitDefs[spGetUnitDefID(unitID) or -1]
	return def and (def.translatedHumanName or def.humanName or def.name) or ("unit #" .. tostring(unitID))
end

---------------------------------------------------------------------------------------
-- small vector helpers (plain numbers, no tables in the hot path)
---------------------------------------------------------------------------------------

local function len3(x, y, z)
	return mathSqrt(x * x + y * y + z * z)
end

local function lerp(a, b, t)
	return a + (b - a) * t
end

-- frame-rate independent smoothing factor
local function smoothing(rate, dt)
	return 1 - mathExp(-rate * dt)
end

local function midPos(unitID)
	local _, _, _, mx, my, mz = spGetUnitPosition(unitID, true)
	return mx, my, mz
end

local function surfaceHeight(x, z)
	return mathMax(spGetGroundHeight(x, z) or 0, 0) -- never below the water surface
end

---------------------------------------------------------------------------------------
-- chase cam: what is the unit focused on?
---------------------------------------------------------------------------------------

-- Explicit list: CMD also holds option/state constants (OPT_RIGHT = 16 = FIGHT, ...).
local CMD_NAMES = {}
for name, label in pairs({
	MOVE = "moving to", FIGHT = "fighting toward", ATTACK = "attacking", AREA_ATTACK = "area attacking",
	PATROL = "patrolling", GUARD = "guarding", REPAIR = "repairing", RECLAIM = "reclaiming",
	RESURRECT = "resurrecting", CAPTURE = "capturing", LOAD_UNITS = "loading", UNLOAD_UNITS = "unloading",
	LOAD_ONTO = "boarding", UNLOAD_UNIT = "unloading", MANUALFIRE = "manual fire", DGUN = "d-gunning",
}) do
	if CMD[name] then
		CMD_NAMES[CMD[name]] = label
	end
end

local function weaponFocus(unitID, def)
	local weapons = def and def.weapons
	if not weapons then
		return nil
	end
	for w = 1, #weapons do
		local targetType, _, tgt = Spring.GetUnitWeaponTarget(unitID, w)
		if targetType == 1 and tgt and spValidUnitID(tgt) then
			local x, y, z = midPos(tgt)
			if x then
				return x, y, z, "attacking " .. unitLabel(tgt)
			end
		elseif targetType == 2 and type(tgt) == "table" and tgt[1] then
			return tgt[1], tgt[2], tgt[3], "firing at ground"
		end
	end
	return nil
end

local function commandFocus(unitID)
	local cmdID, _, _, p1, p2, p3 = Spring.GetUnitCurrentCommand(unitID)
	if not cmdID then
		return nil
	end
	local what = cmdID < 0 and ("building " .. ((UnitDefs[-cmdID] and UnitDefs[-cmdID].translatedHumanName) or "")) or (CMD_NAMES[cmdID] or "order")
	if p3 then -- position (area commands add a radius as p4)
		return p1, p2, p3, what
	end
	if p1 and not p2 then -- a unit or feature id
		if p1 < Game.maxUnits then
			if spValidUnitID(p1) then
				local x, y, z = midPos(p1)
				if x then
					return x, y, z, what .. " " .. unitLabel(p1)
				end
			end
		else
			local x, y, z = Spring.GetFeaturePosition(p1 - Game.maxUnits)
			if x then
				return x, y, z, what
			end
		end
	end
	return nil
end

-- Returns a focus point and a short description of why.
local function pickFocus(unitID, ux, uy, uz, radius)
	local def = UnitDefs[spGetUnitDefID(unitID) or -1]
	local minDist = radius * 1.5
	local function farEnough(x, z)
		local dx, dz = x - ux, z - uz
		return dx * dx + dz * dz > minDist * minDist
	end

	local x, y, z, why = weaponFocus(unitID, def)
	if x and farEnough(x, z) then
		return x, y, z, why
	end
	x, y, z, why = commandFocus(unitID)
	if x and farEnough(x, z) then
		return x, y, z, why
	end
	local vx, vy, vz, speed = Spring.GetUnitVelocity(unitID)
	if speed and speed > 0.3 then
		return ux + vx / speed * 300, uy, uz + vz / speed * 300, "moving"
	end
	local fx, fy, fz = Spring.GetUnitDirection(unitID)
	return ux + (fx or 0) * 300, uy + (fy or 0) * 300, uz + (fz or 1) * 300, "facing"
end

---------------------------------------------------------------------------------------
-- chase cam: camera control
---------------------------------------------------------------------------------------

local function stopChase(reason)
	if not chase then
		return
	end
	local unitID, prevMode = chase.unitID, chase.prevMode
	chase = nil
	-- Back to the camera mode the player had, looking at where the unit was.
	if prevMode and prevMode ~= 0 then
		Spring.SetCameraState({ mode = prevMode }, 0)
	end
	local x, y, z = midPos(unitID)
	if x then
		Spring.SetCameraTarget(x, y, z, 0.3)
	end
	if reason then
		showBanner({ reason }, 5)
	end
end

local function startChase(unitID, quiet)
	if not spValidUnitID(unitID) then
		return false
	end
	stopChase()
	spSendCommands("track off") -- the engine tracker would fight our camera
	local camState = Spring.GetCameraState() or {}
	local ux, uy, uz = midPos(unitID)
	local fx, _, fz = Spring.GetUnitDirection(unitID)
	local h = len3(fx or 0, 0, fz or 1)
	chase = {
		unitID = unitID,
		prevMode = camState.mode,
		fov = camState.fov,
		-- start the smoothed values from the camera's current spot for a glide-in
		cx = camState.px or ux, cy = camState.py or (uy + 300), cz = camState.pz or uz,
		lx = ux, ly = uy, lz = uz,
		hx = (fx or 0) / h, hz = (fz or 1) / h,
		why = "",
		nextLog = 0,
	}
	if not quiet then
		showBanner({ "Chase cam: " .. unitLabel(unitID) .. " #" .. unitID, "Ctrl+F toggle  ·  wheel: distance  ·  Shift+wheel: height" }, 6)
	end
	return true
end

local function updateChase(dt)
	local unitID = chase.unitID
	if not spValidUnitID(unitID) or Spring.GetUnitIsDead(unitID) then
		stopChase(unitLabel(unitID) .. " #" .. unitID .. " was destroyed")
		return
	end
	local ux, uy, uz = midPos(unitID)
	if not ux then
		return -- not visible from the current spectator view
	end
	local radius = Spring.GetUnitRadius(unitID) or 20

	-- what to face
	local fx, fy, fz, why = pickFocus(unitID, ux, uy, uz, radius)
	chase.why = why
	local dx, dz = fx - ux, fz - uz
	local d2 = mathSqrt(dx * dx + dz * dz)
	if d2 > 1 then
		-- heading turns gently so target switches don't whip the camera around
		local a = smoothing(2.5, dt)
		local hx, hz = lerp(chase.hx, dx / d2, a), lerp(chase.hz, dz / d2, a)
		local hl = mathSqrt(hx * hx + hz * hz)
		if hl > 0.001 then
			chase.hx, chase.hz = hx / hl, hz / hl
		end
	end

	-- where the camera wants to be: behind the unit (relative to the heading), above it
	local dist = mathMin(mathMax(radius * 6, 160), 900) * settings.distance
	local height = mathMin(mathMax(radius * 3, 80), 600) * settings.height
	local wx, wz = ux - chase.hx * dist, uz - chase.hz * dist
	local wy = mathMax(uy + height, surfaceHeight(wx, wz) + 40)

	-- what it looks at: between the unit and its focus, so both stay in frame
	local fdx, fdy, fdz = fx - ux, fy - uy, fz - uz
	local flen = len3(fdx, fdy, fdz)
	local ahead = flen > 1 and mathMin(flen * 0.35, dist * 1.2) / flen or 0
	local tx, ty, tz = ux + fdx * ahead, uy + fdy * ahead * 0.5 + radius * 0.5, uz + fdz * ahead

	local ap, al = smoothing(6, dt), smoothing(5, dt)
	chase.cx, chase.cy, chase.cz = lerp(chase.cx, wx, ap), lerp(chase.cy, wy, ap), lerp(chase.cz, wz, ap)
	chase.lx, chase.ly, chase.lz = lerp(chase.lx, tx, al), lerp(chase.ly, ty, al), lerp(chase.lz, tz, al)

	local vx, vy, vz = chase.lx - chase.cx, chase.ly - chase.cy, chase.lz - chase.cz
	local vl = len3(vx, vy, vz)
	if vl < 0.001 then
		return
	end
	vx, vy, vz = vx / vl, vy / vl, vz / vl

	-- first-person controller: position + direction (rotation per CCamera::GetRotFromDir)
	Spring.SetCameraState({
		mode = 0,
		px = chase.cx, py = chase.cy, pz = chase.cz,
		dx = vx, dy = vy, dz = vz,
		rx = mathAcos(vy), ry = mathAtan2(vx, -vz), rz = 0,
		oldHeight = chase.cy - surfaceHeight(chase.cx, chase.cz),
		fov = chase.fov,
	}, 0)

	if target and target.debug and clock >= chase.nextLog then
		chase.nextLog = clock + 2
		log(string.format("chase f=%d focus=%s cam=(%d,%d,%d) unit=(%d,%d,%d)", spGetGameFrame(), why, chase.cx, chase.cy, chase.cz, ux, uy, uz))
	end
end

local function toggleChase()
	if chase then
		stopChase()
		return true
	end
	local sel = Spring.GetSelectedUnits()
	local unitID = sel[1] or (target and target.unitID)
	if unitID and startChase(unitID) then
		return true
	end
	showBanner({ "Select a unit first, then press Ctrl+F for the chase cam" }, 4)
	return true
end

---------------------------------------------------------------------------------------
-- jump (launcher target)
---------------------------------------------------------------------------------------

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

local function sendSkip()
	-- `skip f<frame>` jumps to an absolute sim frame; the engine simulates without
	-- drawing until it gets there (and starts the game if it's still in the pregame).
	spSendCommands("skip f" .. math.max(1, math.floor(target.frame)))
	skipSentAt = clock
end

local function arrive()
	local unitID = target.unitID
	Spring.SelectUnitArray({ unitID })
	if target.chase ~= false then
		startChase(unitID, true)
	else
		spSendCommands("track on " .. unitID)
		local x, y, z = spGetUnitPosition(unitID)
		if x then
			Spring.SetCameraTarget(x, y, z, 0.5)
		end
	end
	if target.pause ~= false then
		spSendCommands("pause 1")
	end
	showBanner({
		"Following " .. (target.label or ("unit #" .. unitID)),
		(target.note or "") .. (target.pause ~= false and "  ·  paused, press Pause to start" or ""),
		target.chase ~= false and "Chase cam on  ·  Ctrl+F toggle  ·  wheel: distance  ·  Shift+wheel: height" or "",
	})
	state = "done"
end

local function setupTarget()
	local t = loadTarget()
	if not t then
		return
	end
	if not isThisReplay(t) then
		log(string.format("standing by: target is for %s, this replay is %s", tostring(t.demoFile), tostring(Game.demoPlayName)))
		return
	end
	if t.token and Spring.GetConfigString(CONSUMED_KEY, "") == t.token then
		log("target already used, playing this replay normally")
		return
	end
	target = t
	state = "pending"
	log(string.format("target unit #%d, jumping to frame %d", t.unitID, t.frame))
end

---------------------------------------------------------------------------------------
-- callins
---------------------------------------------------------------------------------------

function widget:Initialize()
	local isSpec = Spring.GetSpectatingState()
	if not Spring.IsReplay() and not isSpec then
		widgetHandler:RemoveWidget() -- camera tooling is for replays/spectating only
		return
	end
	if WG.fonts then
		font = WG.fonts.getFont(2, 1.6)
	end
	widgetHandler:AddAction(CHASE_ACTION, toggleChase, nil, "p")
	spSendCommands("bind " .. CHASE_KEY .. " " .. CHASE_ACTION)
	keyBound = true
	if Spring.IsReplay() then
		setupTarget()
	end
end

function widget:Shutdown()
	stopChase()
	widgetHandler:RemoveAction(CHASE_ACTION)
	if keyBound then
		spSendCommands("unbind " .. CHASE_KEY .. " " .. CHASE_ACTION)
	end
end

function widget:GetConfigData()
	return { distance = settings.distance, height = settings.height }
end

function widget:SetConfigData(data)
	if type(data) == "table" then
		settings.distance = tonumber(data.distance) or settings.distance
		settings.height = tonumber(data.height) or settings.height
	end
end

function widget:MouseWheel(up, value)
	if not chase then
		return false
	end
	local _, _, _, shift = Spring.GetModKeyState()
	local factor = up and 0.9 or 1.1
	if shift then
		settings.height = mathMin(mathMax(settings.height * factor, 0.2), 4)
	else
		settings.distance = mathMin(mathMax(settings.distance * factor, 0.3), 5)
	end
	return true -- don't also zoom the normal camera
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
			arrive()
		elseif spGetGameFrame() - arrivedFrame > WAIT_FOR_UNIT then
			showBanner({ "Unit #" .. target.unitID .. " never appeared, it may have been built later than expected" })
			state = "done"
		end
	end

	if chase then
		updateChase(dt)
	end
	if bannerUntil and clock > bannerUntil then
		bannerUntil = nil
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
