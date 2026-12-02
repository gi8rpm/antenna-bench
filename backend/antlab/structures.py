"""Houses as wire-grid boxes, so their effect on an antenna can be modelled.

A house is meshed into straight wire segments (walls, a flat or gabled roof)
sitting just above the ground. The mesh cell is a fraction of a wavelength so
the grid behaves as a surface. Real walls are not metal, so the wires can carry
resistance: that turns the grid into a lossy sheet that reflects and absorbs
less. The three materials are planning-level presets, not measured values.
"""
from __future__ import annotations

import math

import numpy as np

from .solver import C0, Wire

# sheet resistance in ohm per square; None means perfect conductor
MATERIALS = {
    "off": {"label": "Ignore houses", "sheet": None, "use": False},
    "light": {"label": "Wood or brick (weak effect)", "sheet": 1000.0, "use": True},
    "typical": {"label": "Typical house (some metal, concrete)", "sheet": 200.0, "use": True},
    "metal": {"label": "Metal-clad (strongest effect)", "sheet": 0.0, "use": True},
}
DEFAULT_MATERIAL = "typical"
MAX_HOUSES = 6
SEG_BUDGET_TOTAL = 300          # antenna + houses, to keep a solve to a fraction of a second
SEG_BUDGET_MIN = 60
CELL_FRACTION = 10.0            # cell = wavelength / this, relaxed up to wavelength / 6 if needed
CELL_RELAX_LIMIT = 6.0
REACH_WAVELENGTHS = 3.0
MIN_REACH_M = 25.0


def validate_houses(raw) -> list[dict]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("Houses must be a list.")
    out = []
    spec = {"x": (-300, 300, 0), "y": (-300, 300, 0), "w": (2, 40, 9), "d": (2, 30, 6),
            "h": (1, 15, 5), "roof": (0, 10, 2.5), "rot": (-720, 720, 0)}
    for item in raw[:MAX_HOUSES]:
        if not isinstance(item, dict):
            raise ValueError("Each house must be an object.")
        h = {}
        for k, (lo, hi, dflt) in spec.items():
            v = item.get(k, dflt)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
                raise ValueError(f"House {k} must be a number from {lo} to {hi}.")
            h[k] = float(v)
        h["rot"] %= 360.0
        out.append(h)
    return out


def _key(p) -> tuple:
    return (round(float(p[0]), 6) + 0.0, round(float(p[1]), 6) + 0.0, round(float(p[2]), 6) + 0.0)


def _local_mesh(h: dict, cell: float, z0: float):
    """Unique segments of the house in local coordinates (x width, y depth, z up)."""
    w, d, ht, rise = h["w"], h["d"], h["h"], h["roof"]
    if rise < 0.5 * cell:
        rise = 0.0
    nx = max(1, round(w / cell))
    ny = max(2, 2 * round(d / (2 * cell)))              # even, so the ridge sits on a grid line
    nz = max(1, round(ht / cell))
    xs = np.linspace(-w / 2, w / 2, nx + 1)
    ys = np.linspace(-d / 2, d / 2, ny + 1)
    zs = z0 + np.linspace(0.0, ht, nz + 1)
    top = z0 + ht

    def roof_z(y):
        return top + (rise * (1.0 - abs(y) / (d / 2)) if rise > 0 else 0.0)

    segs: dict = {}

    def add(p, q):
        a, b = _key(p), _key(q)
        if a != b:
            segs[(min(a, b), max(a, b))] = (p, q)

    def chain(pts):
        for p, q in zip(pts[:-1], pts[1:]):
            add(p, q)

    # walls: rings at every level, verticals up the perimeter
    for z in zs:
        chain([(x, -d / 2, z) for x in xs])
        chain([(x, d / 2, z) for x in xs])
        chain([(-w / 2, y, z) for y in ys])
        chain([(w / 2, y, z) for y in ys])
    for x in xs:
        for y in (-d / 2, d / 2):
            chain([(x, y, z) for z in zs])
    for y in ys:
        for x in (-w / 2, w / 2):
            chain([(x, y, z) for z in zs])
    # roof
    for x in xs:
        chain([(x, y, roof_z(y)) for y in ys])
    for y in ys:
        chain([(x, y, roof_z(y)) for x in xs])
    if rise > 0:
        for x in (-w / 2, w / 2):                       # fill the gable ends with verticals
            for y in ys:
                zt = roof_z(y)
                if zt - top >= 0.5 * cell:
                    n = max(1, round((zt - top) / cell))
                    chain([(x, y, top + (zt - top) * k / n) for k in range(n + 1)])
    return list(segs.values())


def _place(segs, h: dict, ox: float, oy: float):
    th = math.radians(h["rot"])
    c, s = math.cos(th), math.sin(th)

    def T(p):                                            # clockwise from above, like the front end
        return (h["x"] + ox + p[0] * c + p[1] * s, h["y"] + oy - p[0] * s + p[1] * c, p[2])
    return [(T(p), T(q)) for p, q in segs]


def build_houses(houses: list[dict], freq_hi_mhz: float, antenna_segments: int, sheet: float | None,
                 pts_xy=(0.0, 0.0)):
    """Return (wires, info, notes). `pts_xy` is where the antenna sits (the origin)."""
    notes: list[str] = []
    info = {"used": 0, "skipped": 0, "segments": 0, "cell_m": None}
    if not houses:
        return [], info, notes
    lam = C0 / (freq_hi_mhz * 1e6)
    reach = max(MIN_REACH_M, REACH_WAVELENGTHS * lam)
    near = []
    for h in houses:
        r = math.hypot(h["x"], h["y"]) - 0.5 * math.hypot(h["w"], h["d"])
        if r <= reach:
            near.append((max(r, 0.0), h))
    near.sort(key=lambda t: t[0])
    info["skipped"] = len(houses) - len(near)
    budget = max(SEG_BUDGET_MIN, SEG_BUDGET_TOTAL - antenna_segments)

    cell = lam / CELL_FRACTION
    cell_max = lam / CELL_RELAX_LIMIT
    while True:
        a = min(0.25, cell / 10.0)
        z0 = max(0.3, 2.5 * a)
        chosen, total = [], 0
        for _, h in near:
            segs = _local_mesh(h, cell, z0)
            if total + len(segs) > budget:
                continue
            chosen.append((h, segs))
            total += len(segs)
        if len(chosen) == len(near) or cell >= cell_max:
            break
        cell = min(cell * 1.12, cell_max)
    if not chosen and near:
        notes.append("Houses were left out: at this frequency the wire-grid house model needs more "
                     "segments than the online solver allows.")
        info["skipped"] = len(houses)
        return [], info, notes
    left_out = len(near) - len(chosen)
    if left_out > 0:
        notes.append(f"{left_out} farther house{'s were' if left_out > 1 else ' was'} left out to keep the "
                     "calculation quick; the nearest houses are included.")
    info["skipped"] += left_out
    if cell > lam / CELL_FRACTION * 1.01:
        notes.append("Houses are modelled with a coarse wire grid at this frequency, so their effect "
                     "is only approximate.")

    res = 0.0 if not sheet else sheet / cell
    wires = []
    for h, segs in chosen:
        for p, q in _place(segs, h, pts_xy[0], pts_xy[1]):
            wires.append(Wire(np.array([p, q], dtype=float), a, res_per_m=res))
    info.update(used=len(chosen), segments=len(wires), cell_m=round(cell, 2))
    return wires, info, notes


def inside_house(point, h: dict, ox: float = 0.0, oy: float = 0.0) -> bool:
    th = math.radians(h["rot"])
    dx, dy = point[0] - (h["x"] + ox), point[1] - (h["y"] + oy)
    u = dx * math.cos(th) - dy * math.sin(th)
    v = dx * math.sin(th) + dy * math.cos(th)
    return abs(u) < h["w"] / 2 and abs(v) < h["d"] / 2 and point[2] < h["h"] + h["roof"]
