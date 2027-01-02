#!/usr/bin/env python3
"""
Zero-dependency Windows Shared Memory -> UDP bridge for
Assetto Corsa Competizione (ACC) -> Pit Wall Coach.

Uses only Python 3 standard library modules (ctypes, mmap, socket, json, time).
No pip installs required.

ACC does not expose physics telemetry (pedals, tyre temps/pressures, brake temps,
suspension, fuel, ABS/TC) over its native UDP Broadcasting API (port 9000).
Instead, full 60Hz+ telemetry lives in Windows Shared Memory:
  - Local\\acpmf_physics
  - Local\\acpmf_graphics
  - Local\\acpmf_static

This bridge reads those maps at 60Hz (configurable via --hz) and emits compact
JSON UDP datagrams (`proto: "pwc-acc-shm"`) to the Pit Wall Coach UDP recorder:
  node tools/f1-udp-recorder.mjs --out "C:\\YourSyncFolder" --standby

Usage (Windows):
  python tools/acc-shm-bridge.py
  python tools/acc-shm-bridge.py --host 127.0.0.1 --port 20777 --hz 60
  python tools/acc-shm-bridge.py --print-once
  python tools/acc-shm-bridge.py --setup-check
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import socket
import sys
import time
from typing import Any, Dict, Optional

PROTO_TAG = "pwc-acc-shm"
PROTO_VERSION = 1

# ACC Shared Memory v1.8+ struct definitions (_pack_ = 4)
# Matches Kunos ACCSharedMemoryDocumentationV1.8 (Windows UTF-16 wchar_t = 2 bytes).
c_int32 = ctypes.c_int32
c_float = ctypes.c_float
c_wchar = ctypes.c_wchar


class SPageFilePhysics(ctypes.Structure):
    _pack_ = 4
    _fields_ = [
        ("packetId", c_int32),
        ("gas", c_float),
        ("brake", c_float),
        ("fuel", c_float),
        ("gear", c_int32),
        ("rpms", c_int32),
        ("steerAngle", c_float),
        ("speedKmh", c_float),
        ("velocity", c_float * 3),
        ("accG", c_float * 3),
        ("wheelSlip", c_float * 4),
        ("wheelLoad", c_float * 4),
        ("wheelsPressure", c_float * 4),
        ("wheelAngularSpeed", c_float * 4),
        ("tyreWear", c_float * 4),
        ("tyreDirtyLevel", c_float * 4),
        ("tyreCoreTemperature", c_float * 4),
        ("camberRAD", c_float * 4),
        ("suspensionTravel", c_float * 4),
        ("drs", c_float),
        ("tc", c_float),
        ("heading", c_float),
        ("pitch", c_float),
        ("roll", c_float),
        ("cgHeight", c_float),
        ("carDamage", c_float * 5),
        ("numberOfTyresOut", c_int32),
        ("pitLimiterOn", c_int32),
        ("abs", c_float),
        ("kersCharge", c_float),
        ("kersInput", c_float),
        ("autoShifterOn", c_int32),
        ("rideHeight", c_float * 2),
        ("turboBoost", c_float),
        ("ballast", c_float),
        ("airDensity", c_float),
        ("airTemp", c_float),
        ("roadTemp", c_float),
        ("localAngularVel", c_float * 3),
        ("finalFF", c_float),
        ("performanceMeter", c_float),
        ("engineBrake", c_int32),
        ("ersRecoveryLevel", c_int32),
        ("ersPowerLevel", c_int32),
        ("ersHeatCharging", c_int32),
        ("ersIsCharging", c_int32),
        ("kersCurrentKJ", c_float),
        ("drsAvailable", c_int32),
        ("drsEnabled", c_int32),
        ("brakeTemp", c_float * 4),
        ("clutch", c_float),
        ("tyreTempI", c_float * 4),
        ("tyreTempM", c_float * 4),
        ("tyreTempO", c_float * 4),
        ("isAIControlled", c_int32),
        ("tyreContactPoint", (c_float * 3) * 4),
        ("tyreContactNormal", (c_float * 3) * 4),
        ("tyreContactHeading", (c_float * 3) * 4),
        ("brakeBias", c_float),
        ("localVelocity", c_float * 3),
        ("P2PActivations", c_int32),
        ("P2PStatus", c_int32),
        ("currentMaxRpm", c_int32),
        ("mz", c_float * 4),
        ("fx", c_float * 4),
        ("fy", c_float * 4),
        ("slipRatio", c_float * 4),
        ("slipAngle", c_float * 4),
        ("tcinAction", c_int32),
        ("absInAction", c_int32),
        ("suspensionDamage", c_float * 4),
        ("tyreTemp", c_float * 4),
        ("waterTemp", c_float),
        ("brakePressure", c_float * 4),
        ("frontBrakeCompound", c_int32),
        ("rearBrakeCompound", c_int32),
        ("padLife", c_float * 4),
        ("discLife", c_float * 4),
        ("ignitionOn", c_int32),
        ("starterEngineOn", c_int32),
        ("isEngineRunning", c_int32),
        ("kerbVibration", c_float),
        ("slipVibrations", c_float),
        ("gVibrations", c_float),
        ("absVibrations", c_float),
    ]


class SPageFileGraphic(ctypes.Structure):
    _pack_ = 4
    _fields_ = [
        ("packetId", c_int32),
        ("status", c_int32),
        ("session", c_int32),
        ("currentTime", c_wchar * 15),
        ("lastTime", c_wchar * 15),
        ("bestTime", c_wchar * 15),
        ("split", c_wchar * 15),
        ("completedLaps", c_int32),
        ("position", c_int32),
        ("iCurrentTime", c_int32),
        ("iLastTime", c_int32),
        ("iBestTime", c_int32),
        ("sessionTimeLeft", c_float),
        ("distanceTraveled", c_float),
        ("isInPit", c_int32),
        ("currentSectorIndex", c_int32),
        ("lastSectorTime", c_int32),
        ("numberOfLaps", c_int32),
        ("tyreCompound", c_wchar * 33),
        ("replayTimeMultiplier", c_float),
        ("normalizedCarPosition", c_float),
        ("activeCars", c_int32),
        ("carCoordinates", (c_float * 3) * 60),
        ("carID", c_int32 * 60),
        ("playerCarID", c_int32),
        ("penaltyTime", c_float),
        ("flag", c_int32),
        ("penalty", c_int32),
        ("idealLineOn", c_int32),
        ("isInPitLane", c_int32),
        ("surfaceGrip", c_float),
        ("mandatoryPitDone", c_int32),
        ("windSpeed", c_float),
        ("windDirection", c_float),
        ("isSetupMenuVisible", c_int32),
        ("mainDisplayIndex", c_int32),
        ("secondaryDisplayIndex", c_int32),
        ("TC", c_int32),
        ("TCCut", c_int32),
        ("EngineMap", c_int32),
        ("ABS", c_int32),
        ("fuelXLap", c_float),
        ("rainLights", c_int32),
        ("flashingLights", c_int32),
        ("lightsStage", c_int32),
        ("exhaustTemperature", c_float),
        ("wiperLV", c_int32),
        ("DriverStintTotalTimeLeft", c_int32),
        ("DriverStintTimeLeft", c_int32),
        ("rainTyres", c_int32),
        ("sessionIndex", c_int32),
        ("usedFuel", c_float),
        ("deltaLapTime", c_wchar * 15),
        ("iDeltaLapTime", c_int32),
        ("estimatedLapTime", c_wchar * 15),
        ("iEstimatedLapTime", c_int32),
        ("isDeltaPositive", c_int32),
        ("iSplit", c_int32),
        ("isValidLap", c_int32),
        ("fuelEstimatedLaps", c_float),
        ("trackStatus", c_wchar * 33),
        ("missingMandatoryPits", c_int32),
        ("Clock", c_float),
        ("directionLightsLeft", c_int32),
        ("directionLightsRight", c_int32),
        ("GlobalYellow", c_int32),
        ("GlobalYellow1", c_int32),
        ("GlobalYellow2", c_int32),
        ("GlobalYellow3", c_int32),
        ("GlobalWhite", c_int32),
        ("GlobalGreen", c_int32),
        ("GlobalChequered", c_int32),
        ("GlobalRed", c_int32),
        ("mfdTyreSet", c_int32),
        ("mfdFuelToAdd", c_float),
        ("mfdTyrePressureLF", c_float),
        ("mfdTyrePressureRF", c_float),
        ("mfdTyrePressureLR", c_float),
        ("mfdTyrePressureRR", c_float),
        ("trackGripStatus", c_int32),
        ("rainIntensity", c_int32),
        ("rainIntensityIn10min", c_int32),
        ("rainIntensityIn30min", c_int32),
        ("currentTyreSet", c_int32),
        ("strategyTyreSet", c_int32),
        ("gapAhead", c_int32),
        ("gapBehind", c_int32),
    ]


class SPageFileStatic(ctypes.Structure):
    _pack_ = 4
    _fields_ = [
        ("smVersion", c_wchar * 15),
        ("acVersion", c_wchar * 15),
        ("numberOfSessions", c_int32),
        ("numCars", c_int32),
        ("carModel", c_wchar * 33),
        ("track", c_wchar * 33),
        ("playerName", c_wchar * 33),
        ("playerSurname", c_wchar * 33),
        ("playerNick", c_wchar * 33),
        ("sectorCount", c_int32),
        ("maxTorque", c_float),
        ("maxPower", c_float),
        ("maxRpm", c_int32),
        ("maxFuel", c_float),
        ("suspensionMaxTravel", c_float * 4),
        ("tyreRadius", c_float * 4),
        ("maxTurboBoost", c_float),
        ("deprecated_1", c_float),
        ("deprecated_2", c_float),
        ("penaltiesEnabled", c_int32),
        ("aidFuelRate", c_float),
        ("aidTireRate", c_float),
        ("aidMechanicalDamage", c_float),
        ("aidAllowTyreBlankets", c_int32),
        ("aidStability", c_float),
        ("aidAutoClutch", c_int32),
        ("aidAutoBlip", c_int32),
        ("hasDRS", c_int32),
        ("hasERS", c_int32),
        ("hasKERS", c_int32),
        ("kersMaxJ", c_float),
        ("engineBrakeSettingsCount", c_int32),
        ("ersPowerControllerCount", c_int32),
        ("trackSPlineLength", c_float),
        ("trackConfiguration", c_wchar * 33),
        ("ersMaxJ", c_float),
        ("isTimedRace", c_int32),
        ("hasExtraLap", c_int32),
        ("carSkin", c_wchar * 33),
        ("reversedGridPositions", c_int32),
        ("PitWindowStart", c_int32),
        ("PitWindowEnd", c_int32),
        ("isOnline", c_int32),
        ("dryTyresName", c_wchar * 33),
        ("wetTyresName", c_wchar * 33),
    ]


def _round_list(arr: Any, ndigits: int = 3) -> list[float]:
    return [round(float(v), ndigits) for v in arr]


def _clean_str(val: str) -> str:
    return val.split("\x00", 1)[0].strip()


def _find_player_coords(g: SPageFileGraphic) -> tuple[float, float, float]:
    player_id = int(g.playerCarID)
    count = max(0, min(60, int(g.activeCars) if g.activeCars > 0 else 60))
    for i in range(count):
        if int(g.carID[i]) == player_id:
            c = g.carCoordinates[i]
            return (round(float(c[0]), 3), round(float(c[1]), 3), round(float(c[2]), 3))
    c0 = g.carCoordinates[0]
    return (round(float(c0[0]), 3), round(float(c0[1]), 3), round(float(c0[2]), 3))


def is_zero_car_dump(p: SPageFilePhysics) -> bool:
    """Detect zeroed/unloaded car physics frames emitted around garage/pause transitions."""
    return (
        int(p.rpms) <= 0
        and float(p.speedKmh) < 0.5
        and int(p.gear) == 0
        and float(p.gas) < 0.01
        and float(p.brake) < 0.01
        and max(float(t) for t in p.tyreCoreTemperature) <= 0.5
    )


def is_live_driving_frame(p: SPageFilePhysics, g: SPageFileGraphic) -> bool:
    """Return True only when ACC is live on track with initialized non-garage telemetry."""
    return (
        int(g.status) == 2
        and int(g.isSetupMenuVisible) == 0
        and int(p.packetId) > 0
        and int(g.packetId) > 0
        and not is_zero_car_dump(p)
    )


def build_session_end_packet() -> Dict[str, Any]:
    """Emit a lightweight ACC_OFF notification so the recorder closes the session promptly."""
    return {
        "proto": PROTO_TAG,
        "v": PROTO_VERSION,
        "ts": int(time.time() * 1000),
        "status": 0,
    }


PAUSE_KEEPALIVE_INTERVAL_S = 2.0


def build_pause_keepalive_packet(
    status: int = 3,
    setup_menu: int = 0,
    track: str = "",
    car: str = "",
    session: Optional[int] = None,
    session_idx: Optional[int] = None,
) -> Dict[str, Any]:
    """Emit a lightweight pause/garage keepalive so mid-session pauses or pit garage visits don't trip the recorder idle timer."""
    pkt: Dict[str, Any] = {
        "proto": PROTO_TAG,
        "v": PROTO_VERSION,
        "ts": int(time.time() * 1000),
        "status": int(status),
    }
    if setup_menu:
        pkt["setupMenu"] = int(setup_menu)
    if track:
        pkt["track"] = track
    if car:
        pkt["car"] = car
    if session is not None:
        pkt["session"] = int(session)
    if session_idx is not None:
        pkt["sessionIdx"] = int(session_idx)
    return pkt


def _tyre_surface_temps(p: SPageFilePhysics) -> list[float]:
    """Compute per-wheel surface temps from I/M/O averages when populated, falling back to tyreTemp."""
    out: list[float] = []
    for i in range(4):
        ti = float(p.tyreTempI[i])
        tm = float(p.tyreTempM[i])
        to = float(p.tyreTempO[i])
        if ti > 0.5 or tm > 0.5 or to > 0.5:
            out.append(round((ti + tm + to) / 3.0, 1))
        else:
            out.append(round(float(p.tyreTemp[i]), 1))
    return out


def build_packet(
    p: SPageFilePhysics, g: SPageFileGraphic, s: SPageFileStatic
) -> Dict[str, Any]:
    """Serialize one ACC shared-memory snapshot into a compact JSON packet (<1.4 KB)."""
    px, py, pz = _find_player_coords(g)
    return {
        "proto": PROTO_TAG,
        "v": PROTO_VERSION,
        "ts": int(time.time() * 1000),
        "pkt": int(p.packetId),
        "status": int(g.status),
        "setupMenu": int(g.isSetupMenuVisible),
        "session": int(g.session),
        "sessionIdx": int(g.sessionIndex),
        "car": _clean_str(s.carModel),
        "track": _clean_str(s.track),
        "trackLen": round(float(s.trackSPlineLength), 1),
        "online": int(s.isOnline),
        "penEn": int(s.penaltiesEnabled),
        "pitWinS": int(s.PitWindowStart),
        "pitWinE": int(s.PitWindowEnd),
        "aidStab": round(float(s.aidStability), 3),
        "aidClt": int(s.aidAutoClutch),
        "aidBlip": int(s.aidAutoBlip),
        "lap": int(g.completedLaps),
        "numLaps": int(g.numberOfLaps),
        "timeLeft": round(float(g.sessionTimeLeft), 1),
        "lapDistN": round(float(g.normalizedCarPosition), 5),
        "distTraveled": round(float(g.distanceTraveled), 2),
        "lapMs": int(g.iCurrentTime),
        "lastLapMs": int(g.iLastTime),
        "valid": int(g.isValidLap),
        "pos": int(g.position),
        "flag": int(g.flag),
        "globalCheq": int(g.GlobalChequered),
        "pen": round(float(g.penaltyTime), 2),
        "penType": int(g.penalty),
        "pit": 2 if g.isInPit else (1 if g.isInPitLane else 0),
        "pitLim": int(p.pitLimiterOn),
        "mandPit": int(g.mandatoryPitDone),
        "missPit": int(g.missingMandatoryPits),
        "ai": int(p.isAIControlled),
        "engOn": int(p.isEngineRunning),
        "tTemp": round(float(p.roadTemp), 1),
        "aTemp": round(float(p.airTemp), 1),
        "rain": int(g.rainIntensity),
        "rain10": int(g.rainIntensityIn10min),
        "rain30": int(g.rainIntensityIn30min),
        "rainTyres": int(g.rainTyres),
        "grip": int(g.trackGripStatus),
        "thr": round(float(p.gas), 4),
        "brk": round(float(p.brake), 4),
        "clt": round(float(p.clutch), 4),
        "str": round(float(p.steerAngle), 4),
        "gear": int(p.gear) - 1,  # ACC: 0=R, 1=N, 2=1st -> emit -1=R, 0=N, 1=1st
        "rpm": int(p.rpms),
        "spd": round(float(p.speedKmh), 2),
        "vel": _round_list(p.velocity, 3),
        "g": _round_list(p.accG, 3),
        "wpos": [px, py, pz],
        "abs": round(float(p.abs), 3),
        "tc": round(float(p.tc), 3),
        "tcLvl": int(g.TC),
        "tcCut": int(g.TCCut),
        "absLvl": int(g.ABS),
        "engMap": int(g.EngineMap),
        "bb": round(float(p.brakeBias), 4),
        "fPad": int(p.frontBrakeCompound),
        "rPad": int(p.rearBrakeCompound),
        "tSet": int(g.currentTyreSet),
        "fuel": round(float(p.fuel), 3),
        "maxFuel": round(float(s.maxFuel), 1),
        "fuelEstLaps": round(float(g.fuelEstimatedLaps), 2),
        "fuelXLap": round(float(g.fuelXLap), 2),
        "kerb": round(float(p.kerbVibration), 3),
        "turbo": round(float(p.turboBoost), 3),
        "wTemp": round(float(p.waterTemp), 1),
        "autoSh": int(p.autoShifterOn),
        "tP": _round_list(p.wheelsPressure, 2),
        "tT": _round_list(p.tyreCoreTemperature, 1),
        "tSurf": _tyre_surface_temps(p),
        "tW": _round_list(p.tyreWear, 2),
        "bT": _round_list(p.brakeTemp, 1),
        "susp": _round_list(p.suspensionTravel, 4),
        "suspDmg": _round_list(p.suspensionDamage, 1),
        "slip": _round_list(p.slipRatio, 4),
        "slipA": _round_list(p.slipAngle, 4),
        "dmg": _round_list(p.carDamage, 1),
    }


FILE_MAP_READ = 0x0004


class ReadOnlySharedMap:
    """Open an EXISTING Windows named shared-memory section read-only.

    Unlike mmap.mmap(-1, size, tagname, access=ACCESS_READ), which calls
    CreateFileMappingW and can pre-create Local\\acpmf_* as PAGE_READONLY
    before ACC launches, OpenFileMappingW NEVER creates a section.
    """

    def __init__(self, name: str, size: int) -> None:
        self.name = name
        self.size = size
        self._kernel32 = ctypes.windll.kernel32
        self._kernel32.OpenFileMappingW.restype = ctypes.c_void_p
        self._kernel32.OpenFileMappingW.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_wchar_p]
        self._kernel32.MapViewOfFile.restype = ctypes.c_void_p
        self._kernel32.MapViewOfFile.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_size_t,
        ]
        self._kernel32.UnmapViewOfFile.argtypes = [ctypes.c_void_p]
        self._kernel32.CloseHandle.argtypes = [ctypes.c_void_p]

        self._handle = self._kernel32.OpenFileMappingW(FILE_MAP_READ, False, name)
        if not self._handle:
            raise FileNotFoundError(f"Shared memory section not open yet: {name}")
        self._ptr = self._kernel32.MapViewOfFile(self._handle, FILE_MAP_READ, 0, 0, size)
        if not self._ptr:
            self._kernel32.CloseHandle(self._handle)
            self._handle = None
            raise OSError(f"MapViewOfFile failed for {name} (size={size})")

    def read_struct(self, cls: type[ctypes.Structure]) -> ctypes.Structure:
        if not self._ptr:
            raise OSError(f"Shared memory closed: {self.name}")
        obj = cls()
        ctypes.memmove(ctypes.byref(obj), self._ptr, ctypes.sizeof(cls))
        return obj

    def close(self) -> None:
        if getattr(self, "_ptr", None):
            self._kernel32.UnmapViewOfFile(self._ptr)
            self._ptr = None
        if getattr(self, "_handle", None):
            self._kernel32.CloseHandle(self._handle)
            self._handle = None


def open_acc_maps() -> tuple[ReadOnlySharedMap, ReadOnlySharedMap, ReadOnlySharedMap]:
    if os.name != "nt":
        raise RuntimeError(
            "ACC Shared Memory is only available on Windows. "
            "Run this script on the Windows PC running ACC."
        )
    phys = ReadOnlySharedMap("Local\\acpmf_physics", ctypes.sizeof(SPageFilePhysics))
    try:
        gfx = ReadOnlySharedMap("Local\\acpmf_graphics", ctypes.sizeof(SPageFileGraphic))
    except OSError:
        phys.close()
        raise
    try:
        stat = ReadOnlySharedMap("Local\\acpmf_static", ctypes.sizeof(SPageFileStatic))
    except OSError:
        phys.close()
        gfx.close()
        raise
    return phys, gfx, stat


def read_struct(mm: ReadOnlySharedMap, cls: type[ctypes.Structure]) -> ctypes.Structure:
    return mm.read_struct(cls)


def check_acc_setup() -> None:
    print(f"ACC Shared Memory struct sizes (v1.8+):")
    print(f"  SPageFilePhysics : {ctypes.sizeof(SPageFilePhysics)} bytes")
    print(f"  SPageFileGraphic : {ctypes.sizeof(SPageFileGraphic)} bytes")
    print(f"  SPageFileStatic  : {ctypes.sizeof(SPageFileStatic)} bytes")
    docs_cfg = os.path.join(
        os.path.expanduser("~"),
        "Documents",
        "Assetto Corsa Competizione",
        "Config",
        "broadcasting.json",
    )
    if os.path.exists(docs_cfg):
        print(f"Found ACC config: {docs_cfg}")
        try:
            with open(docs_cfg, "r", encoding="utf-8") as f:
                print(f.read().strip())
        except OSError as exc:
            print(f"  (Could not read file: {exc})")
    else:
        print(f"Note: ACC config not found at {docs_cfg} (normal if ACC hasn't run on this machine).")
    print("Note: ACC Shared Memory is enabled automatically on PC while driving on track.")


def run_bridge(host: str, port: int, hz: float, print_once: bool) -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    interval = 1.0 / max(1.0, min(120.0, hz))
    print(f"Pit Wall Coach ACC Shared Memory bridge -> udp://{host}:{port} @ {hz:.0f} Hz")
    print("Waiting for Assetto Corsa Competizione shared memory (Local\\acpmf_*)...")

    maps: Optional[tuple[ReadOnlySharedMap, ReadOnlySharedMap, ReadOnlySharedMap]] = None
    last_pkt = -1
    sent = 0
    last_log = 0.0
    was_live = False
    session_active = False
    in_garage_menu = False
    last_status = -1
    last_keepalive = 0.0

    try:
        while True:
            t0 = time.monotonic()
            if maps is None:
                try:
                    maps = open_acc_maps()
                    print("[connected] Attached to ACC shared memory.")
                except (FileNotFoundError, OSError):
                    time.sleep(1.0)
                    continue

            phys_mm, gfx_mm, stat_mm = maps
            try:
                p = read_struct(phys_mm, SPageFilePhysics)
                g = read_struct(gfx_mm, SPageFileGraphic)
                s = read_struct(stat_mm, SPageFileStatic)
            except OSError as exc:
                print(f"[disconnected] Shared memory lost ({exc}). Reconnecting...")
                for m in maps:
                    try:
                        m.close()
                    except OSError:
                        pass
                maps = None
                was_live = False
                session_active = False
                in_garage_menu = False
                last_pkt = -1
                last_status = -1
                last_keepalive = 0.0
                time.sleep(1.0)
                continue

            status = int(g.status)
            # ACC_STATUS: 0=OFF, 1=REPLAY, 2=LIVE, 3=PAUSE
            if status != 2:
                if status == 0:
                    if session_active:
                        end_pkt = build_session_end_packet()
                        end_encoded = json.dumps(end_pkt, separators=(",", ":")).encode("utf-8")
                        if not print_once:
                            sock.sendto(end_encoded, (host, port))
                        print("[session-end] ACC session exited (ACC_OFF); notified recorder.")
                    was_live = False
                    session_active = False
                    in_garage_menu = False
                    last_keepalive = 0.0
                elif status == 3:
                    if was_live:
                        print("[paused] ACC paused (status=3); sending keepalives...")
                        was_live = False
                    if session_active:
                        now = time.monotonic()
                        if now - last_keepalive >= PAUSE_KEEPALIVE_INTERVAL_S:
                            ka_pkt = build_pause_keepalive_packet(
                                status=3,
                                setup_menu=1 if in_garage_menu else 0,
                                track=_clean_str(s.track),
                                car=_clean_str(s.carModel),
                                session=int(g.session),
                                session_idx=int(g.sessionIndex),
                            )
                            ka_encoded = json.dumps(ka_pkt, separators=(",", ":")).encode("utf-8")
                            if not print_once:
                                sock.sendto(ka_encoded, (host, port))
                            last_keepalive = now
                else:
                    if was_live:
                        print(f"[paused] Left live driving state (status={status}); waiting...")
                        was_live = False
                    in_garage_menu = False
                    last_keepalive = 0.0
                last_pkt = -1
                last_status = status
                time.sleep(0.1)
                continue

            if not is_live_driving_frame(p, g):
                if not in_garage_menu:
                    reason = "setup/garage menu open" if int(g.isSetupMenuVisible) != 0 else "car idle/uninitialized"
                    action = "sending keepalives..." if session_active else "waiting..."
                    print(f"[garage] Skipping non-driving frame ({reason}); {action}")
                    in_garage_menu = True
                    was_live = False
                if session_active:
                    now = time.monotonic()
                    if now - last_keepalive >= PAUSE_KEEPALIVE_INTERVAL_S:
                        ka_pkt = build_pause_keepalive_packet(
                            status=2,
                            setup_menu=1,
                            track=_clean_str(s.track),
                            car=_clean_str(s.carModel),
                            session=int(g.session),
                            session_idx=int(g.sessionIndex),
                        )
                        ka_encoded = json.dumps(ka_pkt, separators=(",", ":")).encode("utf-8")
                        if not print_once:
                            sock.sendto(ka_encoded, (host, port))
                        last_keepalive = now
                last_pkt = -1
                last_status = status
                elapsed = time.monotonic() - t0
                sleep_for = interval - elapsed
                if sleep_for > 0:
                    time.sleep(sleep_for)
                continue

            in_garage_menu = False
            last_status = status
            last_keepalive = 0.0
            session_active = True

            if not was_live:
                was_live = True
                print(
                    f"[live] track={_clean_str(s.track) or '?'} "
                    f"car={_clean_str(s.carModel) or '?'} "
                    f"session={int(g.session)}"
                )

            pkt_id = int(p.packetId)
            if pkt_id != last_pkt or print_once:
                last_pkt = pkt_id
                payload = build_packet(p, g, s)
                encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
                if print_once:
                    print(json.dumps(payload, indent=2))
                    print(f"Packet size: {len(encoded)} bytes")
                    return
                sock.sendto(encoded, (host, port))
                sent += 1
                now = time.monotonic()
                if now - last_log >= 5.0:
                    print(
                        f"[streaming] sent={sent} lap={payload['lap'] + 1} "
                        f"spd={payload['spd']:.0f}km/h size={len(encoded)}B"
                    )
                    last_log = now

            elapsed = time.monotonic() - t0
            sleep_for = interval - elapsed
            if sleep_for > 0:
                time.sleep(sleep_for)
    except KeyboardInterrupt:
        print("\n[stopped] ACC bridge exited cleanly.")
    finally:
        if maps is not None:
            for m in maps:
                try:
                    m.close()
                except OSError:
                    pass
        sock.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Bridge ACC Windows Shared Memory to Pit Wall Coach UDP receiver."
    )
    parser.add_argument("--host", default="127.0.0.1", help="UDP target host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=20777, help="UDP target port (default: 20777)")
    parser.add_argument("--hz", type=float, default=60.0, help="Send rate in Hz (default: 60)")
    parser.add_argument("--print-once", action="store_true", help="Print one decoded packet and exit")
    parser.add_argument("--setup-check", action="store_true", help="Check struct sizes and ACC config")
    args = parser.parse_args()

    if args.setup_check:
        check_acc_setup()
        return

    run_bridge(args.host, args.port, args.hz, args.print_once)


if __name__ == "__main__":
    main()
