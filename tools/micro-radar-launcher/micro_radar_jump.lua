local widget = widget ---@type Widget

--[[
Micro Radar Jump — companion widget for Replay Radar's Micro Radar.

1) Jump: when a replay is opened through micro-radar-launcher (Replay Radar's
   "Watch in BAR" button), the launcher writes LuaUI/Config/micro_radar_target.lua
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
   Ctrl+F toggles it on the selected unit; mouse wheel = distance, Shift+wheel = height;
   Ctrl+H cycles the interface, following or not (minimap + HP bars + XP ranks / nothing / full).
   When the unit dies the camera pulls out to the whole map from above and stays there;
   scrolling the wheel hands the camera back, Ctrl+F leaves the view altogether.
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

local WIDGET_VERSION = "1.0.5"
local TARGET_FILE = "LuaUI/Config/micro_radar_target.lua"
-- Diagnostics: this session's log, flushed line by line so it survives a hang or a
-- killed game (infolog.txt is buffered and overwritten on the next launch). The
-- launcher copies it into its run folder on the next launch.
local LOG_FILE = "LuaUI/Config/micro_radar_log.txt"
local CONSUMED_KEY = "MicroRadarConsumedToken"
-- The skip is sent once the demo server plays the recording ("Beginning demo playback").
-- Before that it waits up to ~30 s after launch, and a skip is dropped or force-starts the
-- game. Waiting for GameStart would be too late: the recorded pregame (choosing start
-- positions, chat) can run for minutes, and skipping it is what BAR's own button does.
local DEMO_START_LINE = "Beginning demo playback"
local START_DELAY = 1.0 -- seconds after playback begins before skipping
local RETRY_AFTER = 10 -- seconds without the skip moving before re-sending it once
local WAIT_FOR_UNIT = 30 * 30 -- frames to wait for the unit to appear after arriving
local BANNER_SECONDS = 12
local CHASE_ACTION = "micro_radar_chase"
local CHASE_KEY = "Ctrl+sc_f"
local UI_ACTION = "micro_radar_ui"
local UI_KEY = "Ctrl+sc_h" -- free in every BAR keybind preset
local UI_MODES = { "minimap", "hidden", "shown" }
local UI_LABELS = { minimap = "clean view, minimap, HP bars and XP ranks", hidden = "clean view, no interface", shown = "full interface" }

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
local demoPlaying = false
local startedAt -- clock when demo playback was seen
local skipFromFrame = 0
local arrivedFrame
local bannerUntil
local bannerLines = {}
local font
local vsx, vsy = Spring.GetViewGeometry()
local keyBound = false

-- persisted (GetConfigData / SetConfigData)
local settings = { distance = 1.0, height = 1.0, ui = "minimap" }
local freeUI = "shown" -- same modes as settings.ui, for the free camera; not persisted
local uiHiddenByUs = false -- we turned the interface off (and must turn it back on)
local minimapFailed = false
local overlay -- what showOverlay() changed, to put back afterwards; nil when off

local chase -- active chase-cam state, or nil
local overview -- whole-map view after the followed unit died, or nil
local startOverview, endOverview, setFreeCamera -- defined with the overview code below

local logFile
local serverFrame -- last GameProgress (demo server's frame), nil until the first one

local function openLog()
	if logFile or not (io and io.open) then
		return
	end
	local ok, f = pcall(io.open, LOG_FILE, "w")
	if ok and f then
		logFile = f
	end
end

local function log(msg)
	spEcho("[Micro Radar] " .. msg)
	if logFile then
		pcall(function()
			local wall = (os and os.date) and os.date("%H:%M:%S") or "--:--:--"
			logFile:write(string.format("%s t=%7.2f f=%6d  %s\n", wall, clock, spGetGameFrame(), msg))
			logFile:flush()
		end)
	end
end

local function speedInfo()
	local userSpeed, speed, paused = Spring.GetGameSpeed()
	return string.format("speed=%s/%s paused=%s server=%s", tostring(userSpeed), tostring(speed), tostring(paused), tostring(serverFrame))
end

local function showBanner(lines, seconds)
	bannerLines = lines
	seconds = seconds or BANNER_SECONDS
	if uiHiddenByUs then
		seconds = mathMin(seconds, 4)
	end
	bannerUntil = clock + seconds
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

-- Clean view. The engine's `hideinterface` (the switch BAR binds to Ctrl+F7
-- or F5) skips every widget's DrawScreen, BAR's minimap included, and BAR's world overlays
-- (selection platters, rank icons, name tags, order effects...) check Spring.IsGUIHidden()
-- and hide too. DrawScreenPost still runs, so the minimap is redrawn from there. (BAR's
-- own widgetHandler:HideInterface, which can keep chosen widgets, is for game widgets only.)

-- Minimap + HP bars on top of the hidden interface.
--  * BAR's Picture-in-Picture minimap replaces the engine's and keeps that one minimized;
--    gl.DrawMiniMap silently draws nothing then. So un-minimize it, at the PiP's spot. The
--    PiP only re-minimizes from DrawScreen, which doesn't run while hidden, and does so by
--    itself once the interface is back.
--  * Health bars hide with the interface unless told otherwise (WG.healthbars).
local function showOverlay()
	if overlay then
		return
	end
	overlay = {}
	local hb = WG.healthbars
	if hb and hb.setDrawWhenGuiHidden and hb.getDrawWhenGuiHidden then
		overlay.healthbars = hb.getDrawWhenGuiHidden() and true or false
		hb.setDrawWhenGuiHidden(true)
	end
	local px, py, sx, sy, minimized = Spring.GetMiniMapGeometry()
	overlay.minimized = minimized
	local mm = WG.minimap
	if mm and mm.isPipMinimapActive and mm.getScreenBounds then
		local l, b, r, t = mm.getScreenBounds()
		if l and r - l > 20 and t - b > 20 then
			local _, viewY = Spring.GetViewGeometry()
			spSendCommands(string.format("minimap geometry %d %d %d %d", l, viewY - t, r - l, t - b))
		end
	end
	gl.SlaveMiniMap(true) -- drawn only when we say so
	if minimized then
		spSendCommands("minimap minimize 0")
	end
	log(string.format("overlay on: minimap was %s,%s %sx%s minimized=%s pip=%s, healthbars api=%s", tostring(px), tostring(py),
		tostring(sx), tostring(sy), tostring(minimized), tostring(mm ~= nil and mm.isPipMinimapActive ~= nil), tostring(overlay.healthbars ~= nil)))
end

local function hideOverlay()
	if not overlay then
		return
	end
	local was = overlay
	overlay = nil
	if was.minimized then
		spSendCommands("minimap minimize 1")
	end
	local hb = WG.healthbars
	if was.healthbars ~= nil and hb and hb.setDrawWhenGuiHidden then
		hb.setDrawWhenGuiHidden(was.healthbars)
	end
	log("overlay off")
end

local function currentUI()
	return (chase or overview) and settings.ui or freeUI
end

local function applyUI()
	local mode = currentUI()
	local want = mode ~= "shown"
	local action = mode == "minimap" and showOverlay or hideOverlay
	local ok, err = pcall(action)
	if not ok then
		log("overlay error: " .. tostring(err))
	end
	if want and not uiHiddenByUs then
		if not Spring.IsGUIHidden() then -- already hidden by the player: leave it to them
			spSendCommands("hideinterface 1")
			uiHiddenByUs = true
			log("interface hidden (" .. mode .. ")")
		end
	elseif not want and uiHiddenByUs then
		uiHiddenByUs = false
		if Spring.IsGUIHidden() then
			spSendCommands("hideinterface 0")
		end
		log("interface restored")
	end
end

-- A chase started from a clean free camera hands its view back, so the interface doesn't
-- flash into a recording when Ctrl+F switches between the two.
local function keepCleanView(was)
	if was.fromClean then
		freeUI = settings.ui
	end
end

local function stopChase(reason)
	if not chase then
		return
	end
	keepCleanView(chase)
	local unitID, prevMode, deselected = chase.unitID, chase.prevMode, chase.deselected
	chase = nil
	applyUI()
	-- reselect the unit we deselected for the clean view (unless the player picked others)
	if deselected and #(Spring.GetSelectedUnits() or {}) == 0 and spValidUnitID(unitID) then
		Spring.SelectUnitArray({ unitID })
	end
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

-- The renderer draws a unit at mix(previous sim position, current sim position, t), with
-- t = the draw frame's offset into the current sim frame (WorldObject::GetDrawPos). Sim
-- positions only change 30 times a second, so a camera placed from Spring.GetUnitPosition
-- steps while the drawn unit glides: fast units (planes) visibly jitter. And
-- Spring.GetUnitViewPosition is no better from Update(), which runs before the engine
-- refreshes draw positions. So the chase cam records the sim position every frame
-- (GameFrame) and interpolates it itself, landing exactly where the unit is drawn.
local function recordSimPos()
	local x, y, z = midPos(chase.unitID)
	if x then
		chase.px, chase.py, chase.pz = chase.sx or x, chase.sy or y, chase.sz or z
		chase.sx, chase.sy, chase.sz = x, y, z
	end
end

local function drawPos()
	-- Not clamped to 0..1: when draw frames are late the engine extrapolates (t up to 1.3
	-- with BAR's SmoothTimeOffset, more without) and the camera has to go along, or the unit
	-- jumps against it on every late frame.
	local t = Spring.GetFrameTimeOffset() or 1
	return lerp(chase.px, chase.sx, t), lerp(chase.py, chase.sy, t), lerp(chase.pz, chase.sz, t)
end

local function startChase(unitID, quiet)
	if not spValidUnitID(unitID) then
		return false
	end
	local prevMode = overview and overview.prevMode
	stopChase()
	if overview then
		keepCleanView(overview)
		overview = nil
	end
	spSendCommands("track off") -- the engine tracker would fight our camera
	local camState = Spring.GetCameraState() or {}
	local ux, uy, uz = midPos(unitID)
	if not ux then
		return false
	end
	local fx, _, fz = Spring.GetUnitDirection(unitID)
	local h = len3(fx or 0, 0, fz or 1)
	local fromClean = freeUI ~= "shown"
	if fromClean then
		settings.ui = freeUI
	end
	chase = {
		unitID = unitID,
		fromClean = fromClean,
		prevMode = prevMode or camState.mode,
		label = unitLabel(unitID),
		fov = camState.fov,
		sx = ux, sy = uy, sz = uz, -- current sim-frame position
		px = ux, py = uy, pz = uz, -- previous sim-frame position
		-- Camera and look point are kept as OFFSETS from the unit, so the camera moves
		-- rigidly with it (no trailing, no jitter) and only turns/zooms are smoothed.
		-- Start from the camera's current spot for a glide-in.
		ox = (camState.px or ux) - ux, oy = (camState.py or (uy + 300)) - uy, oz = (camState.pz or uz) - uz,
		lox = 0, loy = 0, loz = 0,
		hx = (fx or 0) / h, hz = (fz or 1) / h,
		why = "",
		nextLog = 0,
	}
	applyUI()
	if settings.ui ~= "shown" then
		-- no selection circle or order lines in the shot
		Spring.SelectUnitArray({})
		chase.deselected = true
	end
	if not quiet then
		showBanner({ "Chase cam: " .. unitLabel(unitID) .. " #" .. unitID, "Ctrl+F toggle  ·  Ctrl+H interface  ·  wheel: distance  ·  Shift+wheel: height" }, 6)
	end
	return true
end

---------------------------------------------------------------------------------------
-- whole-map view after the unit died
---------------------------------------------------------------------------------------

local OVERVIEW_SECONDS = 4 -- length of the pull-out
local OVERVIEW_MARGIN = 1.05
local OVERVIEW_RX = math.pi * 0.99 -- straight down; the spring camera's own limit
local FREE_CAMERA_MAX = 6000 -- the first-person controller caps its height at 9000

local function dirFromRot(rx, ry) -- CCamera::GetFwdFromRot
	return math.sin(rx) * math.sin(ry), math.cos(rx), -math.sin(rx) * math.cos(ry)
end

-- first-person controller: camera position + rotation
setFreeCamera = function(cx, cy, cz, rx, ry, fov)
	local dx, dy, dz = dirFromRot(rx, ry)
	Spring.SetCameraState({
		mode = 0,
		px = cx, py = cy, pz = cz,
		dx = dx, dy = dy, dz = dz,
		rx = rx, ry = ry, rz = 0,
		oldHeight = cy - surfaceHeight(cx, cz),
		fov = fov,
	}, 0)
end

-- BAR's normal (spring) camera: a point on the ground + distance + rotation
local function setSpringCamera(gx, gz, dist, rx, ry, fov)
	local dx, dy, dz = dirFromRot(rx, ry)
	Spring.SetCameraState({
		mode = 2,
		px = gx, py = surfaceHeight(gx, gz), pz = gz,
		dx = dx, dy = dy, dz = dz,
		dist = dist, rx = rx, ry = ry, rz = 0,
		fov = fov,
	}, 0)
end

-- Distance at which the whole map fits the screen (the spring camera allows 1.333 x map size).
local function wholeMapDistance()
	local sizeX, sizeZ = Game.mapSizeX, Game.mapSizeZ
	local vfov = math.rad(Spring.GetCameraFOV() or 45)
	local tanV = math.tan(vfov / 2)
	local tanH = tanV * vsx / vsy
	local dist = mathMax(sizeZ / 2 / tanV, sizeX / 2 / tanH) * OVERVIEW_MARGIN
	return mathMin(dist, mathMax(sizeX, sizeZ) * 1.33)
end

startOverview = function()
	local was = chase
	chase = nil
	if not was.cx then -- died before the first camera update
		was.cx, was.cy, was.cz = was.sx, was.sy + 300, was.sz
		was.rx, was.ry = math.pi * 0.75, 0
	end
	local dist = wholeMapDistance()
	local gx, gz = Game.mapSizeX / 2, Game.mapSizeZ / 2
	local dx, dy, dz = dirFromRot(OVERVIEW_RX, 0)
	overview = {
		prevMode = was.prevMode, fov = was.fov, fromClean = was.fromClean,
		t = 0, locked = true,
		x0 = was.cx, y0 = was.cy, z0 = was.cz, rx0 = was.rx, ry0 = was.ry,
		gx = gx, gz = gz, dist = dist,
		x1 = gx - dx * dist, y1 = surfaceHeight(gx, gz) - dy * dist, z1 = gz - dz * dist,
	}
	applyUI()
	-- No banner: it would end up in the recording.
	log(string.format("%s #%d was destroyed, pulling out to the whole map (distance %d)", was.label, was.unitID, dist))
end

local function updateOverview(dt)
	local o = overview
	if not o.locked then
		return
	end
	o.t = mathMin(o.t + mathMin(dt, 0.1) / OVERVIEW_SECONDS, 1)
	if o.t >= 1 then
		setSpringCamera(o.gx, o.gz, o.dist, OVERVIEW_RX, 0, o.fov) -- held until the player takes over
		return
	end
	local e = o.t * o.t * (3 - 2 * o.t)
	-- Height grows by a constant ratio (an even zoom), and the camera slides over with it.
	local y = o.y1 > o.y0 and o.y0 > 1 and o.y0 * (o.y1 / o.y0) ^ e or lerp(o.y0, o.y1, e)
	local k = o.y1 ~= o.y0 and (y - o.y0) / (o.y1 - o.y0) or e
	local x, z = lerp(o.x0, o.x1, k), lerp(o.z0, o.z1, k)
	local rx, ry = lerp(o.rx0, OVERVIEW_RX, e), lerp(o.ry0, 0, e)
	if y < FREE_CAMERA_MAX then
		setFreeCamera(x, y, z, rx, ry, o.fov)
		return
	end
	-- Same view through the spring camera: find the ground point it looks at.
	local dx, dy, dz = dirFromRot(rx, ry)
	local ground = surfaceHeight(o.gx, o.gz)
	for _ = 1, 3 do
		local d = (y - ground) / -dy
		ground = surfaceHeight(x + dx * d, z + dz * d)
	end
	local d = (y - ground) / -dy
	setSpringCamera(x + dx * d, z + dz * d, d, rx, ry, o.fov)
end

endOverview = function()
	if not overview then
		return
	end
	local prevMode = overview.prevMode
	keepCleanView(overview)
	overview = nil
	applyUI()
	if prevMode and prevMode ~= 0 and prevMode ~= 2 then
		Spring.SetCameraState({ mode = prevMode }, 0)
	end
	log("left the whole-map view")
end

local function updateChase(dt)
	local unitID = chase.unitID
	if not spValidUnitID(unitID) or Spring.GetUnitIsDead(unitID) then
		startOverview()
		return
	end
	dt = mathMin(dt, 0.1) -- a hitch shouldn't turn into a jump
	local ux, uy, uz = drawPos()
	local radius = Spring.GetUnitRadius(unitID) or 20

	-- what to face (sim positions are fine here: this only steers the smoothed heading)
	local fx, fy, fz, why = pickFocus(unitID, chase.sx, chase.sy, chase.sz, radius)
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

	-- wanted camera offset: behind the unit (relative to the heading), above it
	local dist = mathMin(mathMax(radius * 6, 160), 900) * settings.distance
	local height = mathMin(mathMax(radius * 3, 80), 600) * settings.height
	local wox, woy, woz = -chase.hx * dist, height, -chase.hz * dist

	-- wanted look offset: between the unit and its focus, so both stay in frame
	local fdx, fdy, fdz = fx - ux, fy - uy, fz - uz
	local flen = len3(fdx, fdy, fdz)
	local ahead = flen > 1 and mathMin(flen * 0.35, dist * 1.2) / flen or 0
	local wlx, wly, wlz = fdx * ahead, fdy * ahead * 0.5 + radius * 0.5, fdz * ahead

	local ao, al = smoothing(6, dt), smoothing(5, dt)
	chase.ox, chase.oy, chase.oz = lerp(chase.ox, wox, ao), lerp(chase.oy, woy, ao), lerp(chase.oz, woz, ao)
	chase.lox, chase.loy, chase.loz = lerp(chase.lox, wlx, al), lerp(chase.loy, wly, al), lerp(chase.loz, wlz, al)

	-- rigidly attached to the interpolated unit position; never below the terrain
	local cx, cz = ux + chase.ox, uz + chase.oz
	local cy = mathMax(uy + chase.oy, surfaceHeight(cx, cz) + 40)
	local lx, ly, lz = ux + chase.lox, uy + chase.loy, uz + chase.loz

	local vx, vy, vz = lx - cx, ly - cy, lz - cz
	local vl = len3(vx, vy, vz)
	if vl < 0.001 then
		return
	end
	vx, vy, vz = vx / vl, vy / vl, vz / vl

	chase.cx, chase.cy, chase.cz = cx, cy, cz
	chase.rx, chase.ry = mathAcos(vy), mathAtan2(vx, -vz) -- as CCamera::GetRotFromDir
	setFreeCamera(cx, cy, cz, chase.rx, chase.ry, chase.fov)

	if target and target.debug and clock >= chase.nextLog then
		chase.nextLog = clock + 2
		log(string.format("chase f=%d t=%.2f focus=%s cam=(%d,%d,%d) unit=(%d,%d,%d)", spGetGameFrame(),
			Spring.GetFrameTimeOffset() or -1, why, cx, cy, cz, ux, uy, uz))
	end
end

local function toggleChase()
	if chase then
		stopChase()
		return true
	end
	local selected = Spring.GetSelectedUnits()[1]
	if overview then
		if not (selected and startChase(selected)) then
			endOverview()
		end
		return true
	end
	local unitID = selected or (target and target.unitID)
	if unitID and startChase(unitID) then
		return true
	end
	showBanner({ "Select a unit first, then press Ctrl+F for the chase cam" }, 4)
	return true
end

local function nextUI(current)
	for i, mode in ipairs(UI_MODES) do
		if mode == current then
			return UI_MODES[i % #UI_MODES + 1]
		end
	end
	return UI_MODES[1]
end

local function cycleUI()
	local following = chase or overview
	if following then
		settings.ui = nextUI(settings.ui)
	else
		if freeUI ~= "shown" and not Spring.IsGUIHidden() then
			-- the player brought the interface back with BAR's own key: start over
			freeUI, uiHiddenByUs = "shown", false
		end
		freeUI = nextUI(freeUI)
	end
	log((following and "chase cam" or "free camera") .. " interface -> " .. currentUI())
	applyUI()
	if not following and freeUI == "shown" and Spring.IsGUIHidden() then
		spSendCommands("hideinterface 0") -- hidden by BAR's own key before; "full" must mean full
	end
	if chase and settings.ui ~= "shown" and not chase.deselected then
		Spring.SelectUnitArray({})
		chase.deselected = true
	end
	showBanner({ "Ctrl+H: " .. UI_LABELS[currentUI()] }, 2)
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
	local f = math.max(1, math.floor(target.frame))
	log(string.format("sending skip f%d (%s)", f, speedInfo()))
	spSendCommands("skip f" .. f)
	skipSentAt = clock
	skipFromFrame = spGetGameFrame()
end

local function arrive()
	local unitID = target.unitID
	log(string.format("arrived: unit #%d (%s) exists, %s", unitID, unitLabel(unitID), speedInfo()))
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
		target.chase ~= false and "Chase cam on  ·  Ctrl+F toggle  ·  Ctrl+H interface  ·  wheel: distance  ·  Shift+wheel: height" or "",
	})
	state = "done"
end

local function setupTarget()
	local t = loadTarget()
	if not t then
		log("no target file, playing normally")
		return
	end
	log(string.format("target: match=%s demo=%s unit=#%s frame=%s token=%s (last used token %s)",
		tostring(t.gameID), tostring(t.demoFile), tostring(t.unitID), tostring(t.frame), tostring(t.token),
		tostring(Spring.GetConfigString(CONSUMED_KEY, ""))))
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
	if spGetGameFrame() > 0 then
		demoPlaying = true -- widget (re)loaded mid-replay
	else
		showBanner({ "Micro Radar: jumping to " .. (t.label or ("unit #" .. t.unitID)) .. " once the replay starts" }, 60)
	end
	log(string.format("target unit #%d, jumping to frame %d", t.unitID, t.frame))
end

---------------------------------------------------------------------------------------
-- callins
---------------------------------------------------------------------------------------

function widget:Initialize()
	local isSpec = Spring.GetSpectatingState()
	if Spring.IsReplay() or isSpec then
		openLog() -- not in normal games, which would overwrite the last replay's log
	end
	log(string.format("widget %s on engine %s, %s %s", WIDGET_VERSION, tostring(Engine and (Engine.versionFull or Engine.version)),
		tostring(Game.gameName), tostring(Game.gameVersion)))
	log(string.format("replay=%s spec=%s demo=%s gameID=%s map=%s log=%s", tostring(Spring.IsReplay()), tostring(isSpec),
		tostring(Game.demoPlayName), tostring(Game.gameID), tostring(Game.mapName), logFile and LOG_FILE or "infolog only"))
	if not Spring.IsReplay() and not isSpec then
		log("not a replay and not spectating, unloading")
		widgetHandler:RemoveWidget() -- camera tooling is for replays/spectating only
		return
	end
	if WG.fonts then
		font = WG.fonts.getFont(2, 1.6)
	end
	widgetHandler:AddAction(CHASE_ACTION, toggleChase, nil, "p")
	spSendCommands("bind " .. CHASE_KEY .. " " .. CHASE_ACTION)
	widgetHandler:AddAction(UI_ACTION, cycleUI, nil, "p")
	spSendCommands("bind " .. UI_KEY .. " " .. UI_ACTION)
	keyBound = true
	if Spring.IsReplay() then
		setupTarget()
	end
end

function widget:Shutdown()
	log("shutdown (" .. speedInfo() .. ")")
	pcall(stopChase)
	pcall(endOverview)
	pcall(hideOverlay)
	widgetHandler:RemoveAction(CHASE_ACTION)
	widgetHandler:RemoveAction(UI_ACTION)
	if uiHiddenByUs then -- never leave the player without an interface
		uiHiddenByUs = false
		spSendCommands("hideinterface 0")
	end
	if keyBound then
		spSendCommands("unbind " .. CHASE_KEY .. " " .. CHASE_ACTION)
		spSendCommands("unbind " .. UI_KEY .. " " .. UI_ACTION)
	end
	if logFile then
		pcall(logFile.close, logFile)
		logFile = nil
	end
end

local firstFrameSeen = false

function widget:GameFrame(n)
	if not firstFrameSeen then
		firstFrameSeen = true
		log("first sim frame " .. tostring(n) .. " (" .. speedInfo() .. ")")
	end
	if chase then
		local ok, err = pcall(recordSimPos)
		if not ok then
			log("chase cam error (GameFrame): " .. tostring(err))
			chase = nil
		end
	end
end

-- Game-state events, so a replay that never starts shows how far it got.
function widget:GamePreload()
	log("GamePreload (" .. speedInfo() .. ")")
end

-- No logging in here: an echo would come straight back as another console line.
function widget:AddConsoleLine(msg)
	if not demoPlaying and type(msg) == "string" then
		local line = msg:gsub("^%b[]%s*", "") -- some engines prefix "[f=...]"
		if line:sub(1, #DEMO_START_LINE) == DEMO_START_LINE then
			demoPlaying = true
		end
	end
end

function widget:GameStart()
	demoPlaying = true -- fallback, should the console line ever change
	log("GameStart (" .. speedInfo() .. ")")
end

function widget:GameID(gameID)
	log("GameID " .. tostring(gameID))
end

function widget:GamePaused(playerID, paused)
	log(string.format("GamePaused player=%s paused=%s", tostring(playerID), tostring(paused)))
end

function widget:GameOver()
	log("GameOver (" .. speedInfo() .. ")")
end

function widget:GameProgress(serverFrameNum)
	serverFrame = serverFrameNum
	if state ~= "done" then
		log("GameProgress server frame " .. tostring(serverFrameNum))
	end
end

function widget:GetConfigData()
	return { distance = settings.distance, height = settings.height, ui = settings.ui }
end

function widget:SetConfigData(data)
	if type(data) == "table" then
		settings.distance = tonumber(data.distance) or settings.distance
		settings.height = tonumber(data.height) or settings.height
		if UI_LABELS[data.ui] then
			settings.ui = data.ui
		end
	end
end

function widget:MouseWheel(up, value)
	if overview and overview.locked and overview.t >= 1 then
		overview.locked = false -- zooming takes the camera back, the clean view stays
	end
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

local nextBeat = 0

function widget:Update(dt)
	clock = clock + dt
	if clock >= nextBeat then
		-- every 3 s while jumping (and for the first 2 minutes), then every 30 s
		nextBeat = clock + (((state and state ~= "done") or clock < 120) and 3 or 30)
		log(string.format("heartbeat state=%s chase=%s %s", tostring(state), chase and tostring(chase.unitID) or "off", speedInfo()))
	end

	if state == "pending" then
		if demoPlaying and not startedAt then
			startedAt = clock
			log("demo playback began, skipping in " .. START_DELAY .. " s")
		end
		if startedAt and clock - startedAt >= START_DELAY then
			bannerUntil = nil
			-- Mark as used before skipping, so a crash or quit mid-skip can't loop.
			if target.token then
				Spring.SetConfigString(CONSUMED_KEY, target.token)
			end
			if spGetGameFrame() < target.frame then
				sendSkip()
				state = "skipping"
			else
				log("already at or past the target frame, no skip needed")
				state = "waitingForUnit"
				arrivedFrame = spGetGameFrame()
			end
		end
	elseif state == "skipping" then
		if spGetGameFrame() >= target.frame - 1 then
			log(string.format("skip reached frame %d after %.1f s", spGetGameFrame(), clock - skipSentAt))
			state = "waitingForUnit"
			arrivedFrame = spGetGameFrame()
		elseif not retried and clock - skipSentAt > RETRY_AFTER and spGetGameFrame() - skipFromFrame < 60 then
			-- hasn't moved two game seconds: the skip was lost
			retried = true
			log("skip didn't start after " .. RETRY_AFTER .. " s, retrying (" .. speedInfo() .. ")")
			sendSkip()
		end
	elseif state == "waitingForUnit" then
		if spValidUnitID(target.unitID) then
			arrive()
		elseif spGetGameFrame() - arrivedFrame > WAIT_FOR_UNIT then
			log("unit #" .. target.unitID .. " not found " .. WAIT_FOR_UNIT .. " frames after arriving")
			showBanner({ "Unit #" .. target.unitID .. " never appeared, it may have been built later than expected" })
			state = "done"
		end
	end

	if chase then
		local ok, err = pcall(updateChase, dt)
		if not ok then
			log("chase cam error: " .. tostring(err))
			chase = nil
			showBanner({ "Chase cam stopped after an error (details in LuaUI/Config/micro_radar_log.txt)" }, 8)
		end
	end
	if overview then
		local ok, err = pcall(updateOverview, dt)
		if not ok then
			log("whole-map view error: " .. tostring(err))
			pcall(endOverview)
			overview = nil
		end
	end
	if (uiHiddenByUs or overlay) and not chase and not overview then
		applyUI()
	end
	if bannerUntil and clock > bannerUntil then
		bannerUntil = nil
	end
end

local function drawBanner()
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

---------------------------------------------------------------------------------------
-- XP rank chevrons next to the HP bars
---------------------------------------------------------------------------------------

-- BAR's Rank Icons widget always hides with the interface, so in clean view its icons are
-- drawn here instead: same images and rank steps (WG.rankicons), at the right end of the
-- health bar (sizes from gui_healthbars_gl4.lua and its shader).
local RANK_MAX_DISTANCE = 2300
local BAR_HALF_WIDTH, BAR_SCALE, BAR_HEIGHT_OFFSET = 2.56, 4, 3
-- half the width of the drawing inside each square rank image, as a fraction of the image
local RANK_HALF_WIDTH = { 0.1, 0.11, 0.2, 0.29, 0.1, 0.19, 0.28, 0.26, 0.38, 0.49, 0.26, 0.38, 0.49, 0.4, 0.4, 0.4 }
local rankBarSize = {} -- unitDefID -> health bar size multiplier, false = no rank shown
local ranksFailed = false

local function barSizeOf(unitDefID)
	local size = rankBarSize[unitDefID]
	if size == nil then
		local def = UnitDefs[unitDefID]
		if not def or (def.customParams and def.customParams.drone) then
			size = false
		else
			local radius = (Spring.GetUnitDefDimensions(unitDefID) or {}).radius or 30
			size = mathMin(1.45, mathMax(0.85, radius / 150 + mathMin(0.6, (def.power or 0) / 4000)))
				+ mathMin(0.6, (def.health or 0) / 22000)
		end
		rankBarSize[unitDefID] = size
	end
	return size
end

local function drawRankQuad(y, x1, y1, x2, y2)
	gl.Translate(0, y, 0)
	gl.Billboard()
	gl.TexRect(x1, y1, x2, y2)
end

local function drawRanks()
	local api = WG.rankicons
	if not (api and api.getRank and api.getRankTextures) then
		return
	end
	local textures = api.getRankTextures()
	local maxDist = RANK_MAX_DISTANCE * (api.getDrawDistance and api.getDrawDistance() or 1)
	local hb = WG.healthbars
	local barHeight = hb and hb.getHeight and hb.getHeight() or 0.9
	local barScale = hb and hb.getScale and hb.getScale() or 1
	local variable = not (hb and hb.getVariableSizes) or hb.getVariableSizes()
	local cx, cy, cz = Spring.GetCameraPosition()
	local units = Spring.GetVisibleUnits(-1, nil, false) or {}
	local begun = false
	for i = 1, #units do
		local unitID = units[i]
		local unitDefID = spGetUnitDefID(unitID)
		local xp = unitDefID and Spring.GetUnitExperience(unitID)
		local size = xp and xp > 0 and barSizeOf(unitDefID)
		if size then
			local rank = api.getRank(unitDefID, xp)
			local ux, uy, uz = spGetUnitPosition(unitID)
			if rank > 1 and textures[rank] and ux and len3(ux - cx, uy - cy, uz - cz) < maxDist then
				if not begun then
					begun = true
					gl.DepthTest(true)
					gl.DepthMask(false)
					gl.Blending(GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA)
					gl.Color(1, 1, 1, 1)
				end
				size = (variable and size or 1) * barScale
				local s = BAR_SCALE * size
				local half = barHeight * s * 2.5
				local x = (BAR_HALF_WIDTH + 0.35) * s + half * 2 * (RANK_HALF_WIDTH[rank] or 0.4)
				local y = barHeight * s * 0.5
				gl.Texture(textures[rank])
				gl.DrawFuncAtUnit(unitID, false, drawRankQuad, (UnitDefs[unitDefID].height or 30) + 24 * size + BAR_HEIGHT_OFFSET,
					x - half, y - half, x + half, y + half)
			end
		end
	end
	if begun then
		gl.Texture(false)
		gl.DepthTest(false)
	end
end

function widget:DrawWorld()
	-- with the interface shown, BAR draws them itself
	if not overlay or ranksFailed or not Spring.IsGUIHidden() then
		return
	end
	local ok, err = pcall(drawRanks)
	if not ok then
		ranksFailed = true
		gl.Texture(false)
		gl.DepthTest(false)
		log("can't draw XP ranks: " .. tostring(err))
	end
end

function widget:DrawScreen()
	drawBanner()
end

-- Runs even while the interface is hidden (DrawScreen doesn't).
function widget:DrawScreenPost()
	if not Spring.IsGUIHidden() then
		return
	end
	if currentUI() == "minimap" and not minimapFailed then
		-- showOverlay() made the engine minimap drawable at BAR's minimap position
		local ok, err = pcall(gl.DrawMiniMap)
		if not ok then
			minimapFailed = true
			log("can't draw the minimap in clean view: " .. tostring(err))
		end
	end
	drawBanner()
end
