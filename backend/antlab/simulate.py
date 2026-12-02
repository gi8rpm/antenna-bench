"""Turn a validated request into a full simulation result (JSON-ready dict)."""
from __future__ import annotations

import math
import time

import numpy as np

from . import antennas, solver, structures
from .solver import C0, Geometry

MAX_SEGMENTS = 240
MAX_COST_HOUSES = 1.2e6   # same budget when houses are in the model
MAX_HOUSE_SWEEP = 9
MAX_COST = 5.0e5          # S^2 * (solves) budget; keeps one request to a few seconds
GAIN_FLOOR_DB = -60.0

BANDS = [
    ("160m", "160 m", 1.8, 2.0),
    ("80m", "80 m", 3.5, 3.8),
    ("40m", "40 m", 7.0, 7.2),
    ("30m", "30 m", 10.1, 10.15),
    ("20m", "20 m", 14.0, 14.35),
    ("17m", "17 m", 18.068, 18.168),
    ("15m", "15 m", 21.0, 21.45),
    ("12m", "12 m", 24.89, 24.99),
    ("10m", "10 m", 28.0, 29.7),
    ("6m", "6 m", 50.0, 52.0),
    ("2m", "2 m", 144.0, 146.0),
]


def meta() -> dict:
    bands = []
    for bid, label, lo, hi in BANDS:
        centre = 0.5 * (lo + hi)
        pad = max(0.5 * (hi - lo), 0.03 * centre)
        bands.append({"id": bid, "label": label, "start": lo, "stop": hi, "centre": round(centre, 4),
                      "sweep_start": round(lo - pad, 4), "sweep_stop": round(hi + pad, 4)})
    return {
        "bands": bands,
        "grounds": [{"id": k, "label": v[0]} for k, v in solver.GROUNDS.items()],
        "antennas": [{"id": k, **{kk: vv for kk, vv in v.items()}} for k, v in antennas.ANTENNAS.items()],
        "templates": [{"id": k, "label": v} for k, v in antennas.TEMPLATES],
        "house_materials": [{"id": k, "label": v["label"]} for k, v in structures.MATERIALS.items()],
        "default_house_material": structures.DEFAULT_MATERIAL,
        "limits": {"min_mhz": 1.0, "max_mhz": 500.0, "max_wires": antennas.MAX_CUSTOM_WIRES,
                   "max_points": antennas.MAX_CUSTOM_POINTS, "max_total_points": antennas.MAX_CUSTOM_TOTAL,
                   "coord": antennas.COORD_LIMIT},
    }


# ------------------------------------------------------------------ helpers
def _num(d: dict, key: str, lo: float, hi: float, default: float, label: str) -> float:
    v = d.get(key, default)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(f"{label} must be a number.")
    if v < lo or v > hi:
        raise ValueError(f"{label} must be between {lo} and {hi}.")
    return float(v)


def _swr(z: complex, z0: float) -> float:
    gamma = abs((z - z0) / (z + z0))
    if gamma >= 0.9999:
        return 99.0
    return (1.0 + gamma) / (1.0 - gamma)


def _db(g):
    return 10.0 * np.log10(np.maximum(g, 10 ** (GAIN_FLOOR_DB / 10.0)))


def _r(x, n=3):
    return None if x is None else round(float(x), n)


def _bandwidth(freqs, swrs, limit=2.0):
    i = int(np.argmin(swrs))
    if swrs[i] >= limit:
        return None
    lo = i
    while lo > 0 and swrs[lo - 1] < limit:
        lo -= 1
    hi = i
    while hi < len(swrs) - 1 and swrs[hi + 1] < limit:
        hi += 1

    def cross(a, b):  # linear interpolation of the limit crossing between points a (<) and b (>)
        return freqs[a] + (limit - swrs[a]) * (freqs[b] - freqs[a]) / (swrs[b] - swrs[a])

    f_lo = freqs[lo] if lo == 0 else cross(lo, lo - 1)
    f_hi = freqs[hi] if hi == len(swrs) - 1 else cross(hi, hi + 1)
    return [float(f_lo), float(f_hi)]


def _gain_at(geom, I, f, ground, zin, theta, bearing):
    U = solver.radiation_intensity(geom, I, f, ground, theta, bearing)
    return _db(solver.gain_from_intensity(U, zin))


# ------------------------------------------------------------------ request parsing
class Ctx:
    """Validated request values."""


def _parse(req: dict) -> Ctx:
    if not isinstance(req, dict):
        raise ValueError("Request must be a JSON object.")
    c = Ctx()
    c.kind = req.get("antenna")
    c.params = antennas.validate_params(c.kind, req.get("params"))
    c.custom = antennas.validate_custom(req.get("custom")) if c.kind == "custom" else None
    lo, hi = 1.0, 500.0
    c.design = _num(req, "design_mhz", lo, hi, 14.175, "Design frequency")
    c.freq = _num(req, "freq_mhz", lo, hi, c.design, "Frequency")
    c.z0 = _num(req, "z0", 10, 600, 50, "Reference impedance")
    c.radius = _num(req, "wire_radius_mm", 0.1, 30, 1.0, "Wire radius") / 1000.0
    c.rotation = _num(req, "rotation_deg", -360, 720, 0, "Rotation") % 360.0
    gid = req.get("ground", "average")
    if not isinstance(gid, str):
        raise ValueError("Ground must be a string.")
    c.ground = solver.ground_from_id(gid)
    if c.kind == "vertical" and c.ground is None:
        raise ValueError("A vertical standing on the ground needs a ground type other than free space.")
    mat = req.get("house_material", structures.DEFAULT_MATERIAL)
    if not isinstance(mat, str) or mat not in structures.MATERIALS:
        raise ValueError("Unknown house material.")
    c.house_material = mat
    c.houses = structures.validate_houses(req.get("houses")) if structures.MATERIALS[mat]["use"] else []
    c._hcache = None
    sw = req.get("sweep") or {}
    if not isinstance(sw, dict):
        raise ValueError("Sweep must be an object.")
    c.f_start = _num(sw, "start", lo, hi, c.freq * 0.95, "Sweep start")
    c.f_stop = _num(sw, "stop", lo, hi, c.freq * 1.05, "Sweep stop")
    if c.f_stop <= c.f_start:
        raise ValueError("Sweep stop must be above sweep start.")
    c.n_pts = int(round(_num(sw, "points", 5, 41, 21, "Sweep points")))
    return c


def _geometry(c: Ctx, params: dict):
    wires, feed, dims, notes, min_z = antennas.build(
        c.kind, params, c.design * 1e6, c.radius, c.rotation,
        custom=c.custom, has_ground=c.ground is not None)
    n_ant = sum(len(w.pts) - 1 for w in wires)
    if n_ant > MAX_SEGMENTS:
        raise ValueError("This model needs too many segments for the online solver.")
    house_wires = []
    if c.houses:
        if c._hcache is None:                      # mesh once per request, not once per tuning step
            sheet = structures.MATERIALS[c.house_material]["sheet"]
            c._hcache = structures.build_houses(c.houses, max(c.f_stop, c.freq), n_ant, sheet)
        house_wires = c._hcache[0]
    geom = Geometry(wires + house_wires, feed, auto_ground=(c.kind == "custom" and c.ground is not None))
    geom.n_ant_wires = len(wires)
    geom.n_ant_segments = n_ant
    return geom, wires, feed, dims, notes, min_z


# ------------------------------------------------------------------ tuning
TUNE_KEY = {"dipole": "length_pct", "inverted_v": "length_pct",
            "vertical": "length_pct", "yagi": "driven_wl", "custom": "scale_pct"}


def _quad(c: Ctx, geom: Geometry, fast: bool = False):
    """Gauss orders for the matrix fill: lighter when houses make the system large."""
    if geom.S <= geom.n_ant_segments:
        return 8, 6
    return (4, 3) if fast else (6, 4)


def tune(req: dict) -> dict:
    """Find the value of the main length parameter that makes the feed resonant
    (zero reactance) at the chosen frequency. If the ends of the range do not
    bracket a resonance, scan for rising crossings and take the best matched."""
    c = _parse(req)
    key = TUNE_KEY[c.kind]
    spec = next(p for p in antennas.ANTENNAS[c.kind]["params"] if p["key"] == key)
    fe = c.freq * 1e6

    def zin_at(v):
        geom = _geometry(c, dict(c.params, **{key: v}))[0]
        return solver.solve(geom, fe, c.ground, *_quad(c, geom, fast=True))[1]

    lo, hi = float(spec["min"]), float(spec["max"])
    try:
        z_lo, z_hi = zin_at(lo), zin_at(hi)
        bracketed = z_lo.imag <= 0 <= z_hi.imag
    except ValueError:
        bracketed = False
    if not bracketed:
        xs = np.linspace(lo, hi, 15)
        zs = []
        for v in xs:
            try:
                zs.append(zin_at(float(v)))
            except ValueError:
                zs.append(None)
        best = None
        for i in range(len(xs) - 1):
            za, zb = zs[i], zs[i + 1]
            if za is None or zb is None or not (za.imag <= 0 <= zb.imag):
                continue
            t = -za.imag / (zb.imag - za.imag) if zb.imag != za.imag else 0.5
            r = za.real + t * (zb.real - za.real)
            score = _swr(complex(max(r, 0.1), 0.0), c.z0)
            if best is None or score < best[0]:
                best = (score, float(xs[i]), float(xs[i + 1]))
        if best is None:
            raise ValueError("This antenna cannot be made resonant here by changing its size. "
                             "Try a different height, shape or frequency.")
        lo, hi = best[1], best[2]
    for _ in range(20):
        mid = 0.5 * (lo + hi)
        if zin_at(mid).imag < 0:
            lo = mid
        else:
            hi = mid
    decimals = max(0, -int(math.floor(math.log10(spec["step"]))))
    value = round(0.5 * (lo + hi), decimals)
    value = min(max(value, spec["min"]), spec["max"])
    z = zin_at(value)
    return {"key": key, "value": value, "zin": [_r(z.real, 2), _r(z.imag, 2)]}


def template(req: dict) -> dict:
    """Starting wires for the custom editor, from a standard antenna at a design frequency."""
    if not isinstance(req, dict):
        raise ValueError("Request must be a JSON object.")
    tid = req.get("template")
    if not isinstance(tid, str):
        raise ValueError("Choose a template.")
    mhz = _num(req, "design_mhz", 1.0, 500.0, 14.175, "Design frequency")
    params = req.get("params")
    if params is not None and not isinstance(params, dict):
        raise ValueError("Antenna parameters must be an object.")
    return antennas.template(tid, params, mhz * 1e6)


# ------------------------------------------------------------------ main
def run(req: dict) -> dict:
    t0 = time.perf_counter()
    c = _parse(req)
    geom, wires, feed, dims, notes, min_z = _geometry(c, c.params)
    ground, freq = c.ground, c.freq
    houses_on = geom.S > geom.n_ant_segments
    if houses_on:
        c.n_pts = min(c.n_pts, MAX_HOUSE_SWEEP)        # each frequency costs a full solve with the houses in
    if geom.S ** 2 * (c.n_pts + 1) > (MAX_COST_HOUSES if houses_on else MAX_COST):
        raise ValueError("Too many sweep points for this antenna size. Reduce the sweep points.")

    warnings = list(notes)
    house_info = None
    if c.houses:
        _, hinfo, hnotes = c._hcache
        warnings += hnotes
        house_info = dict(hinfo, material=c.house_material, requested=len(c.houses))
        for w in wires:
            if any(structures.inside_house(p, h) for h in c.houses for p in w.pts):
                warnings.append("Part of the antenna is inside a house. Move it clear of the walls and roof "
                                "or the result will not mean much.")
                break
    if c.kind == "custom":
        for wa, wb in geom.near_misses(5 * c.radius):
            if wa >= geom.n_ant_wires or wb >= geom.n_ant_wires:
                continue
            warnings.append(f"Wire {wa + 1} and wire {wb + 1} nearly touch but are not connected. "
                            "To connect them, give both a point at exactly the same position.")
    lam_eval = C0 / (freq * 1e6)
    if ground is not None and ground.kind == "real" and min_z < 0.1 * lam_eval and not geom.has_ground_contact:
        warnings.append("The antenna is lower than 0.1 wavelength over real ground. "
                        "The ground model is approximate there, so treat impedance with caution.")

    # ---- SWR sweep
    f_list = np.linspace(c.f_start, c.f_stop, c.n_pts)
    zs = [solver.solve(geom, f * 1e6, ground, *_quad(c, geom, fast=True))[1] for f in f_list]
    swrs = np.array([_swr(z, c.z0) for z in zs])
    sweep = [{"f": _r(f, 4), "r": _r(z.real, 2), "x": _r(z.imag, 2), "swr": _r(s, 3)}
             for f, z, s in zip(f_list, zs, swrs)]
    best = int(np.argmin(swrs))
    bw = _bandwidth(f_list, swrs)

    # ---- pattern at the chosen frequency
    fe = freq * 1e6
    I, zin = solver.solve(geom, fe, ground, *_quad(c, geom))
    swr_here = _swr(zin, c.z0)
    tmax = 90.0 if ground is not None else 180.0
    thetas = np.arange(0.0, tmax + 1e-9, 3.0)
    bears = np.arange(0.0, 360.0 + 1e-9, 4.0)
    TH, BR = np.meshgrid(thetas, bears, indexing="ij")
    G = _gain_at(geom, I, fe, ground, zin, TH, BR)

    # refine the peak on a fine local grid
    i, j = np.unravel_index(int(np.argmax(G)), G.shape)
    t_c, b_c = thetas[i], bears[j]
    t_fine = np.arange(max(0.0, t_c - 3.0), min(tmax, t_c + 3.0) + 1e-9, 0.25)
    b_fine = np.arange(b_c - 4.0, b_c + 4.0 + 1e-9, 0.5)
    TF, BF = np.meshgrid(t_fine, b_fine, indexing="ij")
    GF = _gain_at(geom, I, fe, ground, zin, TF, BF)
    fi, fj = np.unravel_index(int(np.argmax(GF)), GF.shape)
    g_max, th_max, b_max = float(GF[fi, fj]), float(TF[fi, fj]), float(BF[fi, fj]) % 360.0

    # azimuth cut at the peak elevation
    az_b = np.arange(0.0, 360.0 + 1e-9, 2.0)
    az_g = _gain_at(geom, I, fe, ground, zin, np.full_like(az_b, th_max), az_b)
    directional = bool(az_g.max() - az_g.min() > 3.0)
    g_back = float(_gain_at(geom, I, fe, ground, zin, np.array([th_max]),
                            np.array([(b_max + 180.0) % 360.0]))[0])
    fb = float(np.clip(g_max - g_back, 0.0, 60.0))

    # elevation cut through the main lobe (front side and back side)
    elev = np.arange(0.0, 90.0 + 1e-9, 1.0) if ground is not None else np.arange(-90.0, 90.0 + 1e-9, 2.0)
    th_cut = 90.0 - elev
    front = _gain_at(geom, I, fe, ground, zin, th_cut, np.full_like(th_cut, b_max))
    back = _gain_at(geom, I, fe, ground, zin, th_cut, np.full_like(th_cut, (b_max + 180.0) % 360.0))

    eff = solver.radiation_efficiency(geom, I, fe, ground, zin)
    fpt = wires[feed[0]].pts[feed[1]]
    return {
        "design_mhz": _r(c.design, 4),
        "freq_mhz": _r(freq, 4),
        "z0": c.z0,
        "geometry": {
            "wires": [{"points": np.round(w.pts, 3).tolist(), "radius": w.radius} for w in wires],
            "feed": np.round(fpt, 3).tolist(),
            "dimensions": [{k: (_r(v, 3) if isinstance(v, float) else v) for k, v in d.items()} for d in dims],
            "wavelength_m": _r(lam_eval, 3),
            "segments": int(geom.n_ant_segments),
        },
        "houses": house_info,
        "summary": {
            "zin": [_r(zin.real, 2), _r(zin.imag, 2)],
            "swr": _r(swr_here, 3),
            "best_swr": {"swr": _r(swrs[best], 3), "f": _r(f_list[best], 4)},
            "bandwidth_mhz": None if bw is None else [_r(bw[0], 4), _r(bw[1], 4)],
            "gain_dbi": _r(g_max, 2),
            "takeoff_deg": _r(90.0 - th_max, 1) if ground is not None else None,
            "directional": directional,
            "bearing_deg": _r(b_max, 1),
            "front_to_back_db": _r(fb, 1),
            "efficiency": _r(min(eff, 1.0), 3),
        },
        "sweep": sweep,
        "pattern": {
            "theta": thetas.tolist(),
            "bearing": bears.tolist(),
            "gain_dbi": np.round(G, 2).tolist(),   # rows = theta, cols = bearing
        },
        "cuts": {
            "azimuth": {"elevation_deg": _r(90.0 - th_max, 1), "bearing": az_b.tolist(),
                        "gain_dbi": np.round(az_g, 2).tolist()},
            "elevation": {"bearing_deg": _r(b_max, 1), "elevation": elev.tolist(),
                          "front": np.round(front, 2).tolist(), "back": np.round(back, 2).tolist()},
        },
        "warnings": warnings,
        "elapsed_ms": int(round((time.perf_counter() - t0) * 1000)),
    }
