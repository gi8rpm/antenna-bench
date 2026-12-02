"""Antenna generators: friendly parameters -> wire geometry for the solver.

Coordinates: x = east, y = north, z = up (metres). Bearings are compass
bearings, clockwise from north. `rotation_deg` turns the whole antenna
clockwise as seen from above.
"""
from __future__ import annotations

import math

import numpy as np

from .solver import C0, Wire

SEGMENTS_PER_WAVELENGTH = 30

# Parameter specs drive both validation and the web UI.
ANTENNAS = {
    "dipole": {
        "label": "Dipole",
        "blurb": "Horizontal half-wave wire, fed in the middle. Runs east-west at 0° rotation.",
        "params": [
            {"key": "height_m", "label": "Height", "unit": "m", "min": 1, "max": 60, "step": 0.5, "default": 10},
            {"key": "length_pct", "label": "Length (% of half-wave)", "unit": "%", "min": 80, "max": 110, "step": 0.1, "default": 95},
        ],
    },
    "inverted_v": {
        "label": "Inverted V",
        "blurb": "Dipole with the middle raised and the ends drooping.",
        "params": [
            {"key": "apex_m", "label": "Apex height", "unit": "m", "min": 3, "max": 60, "step": 0.5, "default": 12},
            {"key": "angle_deg", "label": "Angle between legs", "unit": "°", "min": 60, "max": 180, "step": 1, "default": 120},
            {"key": "length_pct", "label": "Total length (% of half-wave)", "unit": "%", "min": 80, "max": 110, "step": 0.1, "default": 96},
        ],
    },
    "vertical": {
        "label": "Vertical",
        "blurb": "Quarter-wave vertical standing on the ground, fed at its base.",
        "params": [
            {"key": "length_pct", "label": "Length (% of quarter-wave)", "unit": "%", "min": 80, "max": 110, "step": 0.1, "default": 95},
        ],
    },
    "yagi": {
        "label": "Yagi",
        "blurb": "Driven element with a reflector and directors, beam pointing north at 0° rotation.",
        "params": [
            {"key": "elements", "label": "Elements", "unit": "", "min": 2, "max": 6, "step": 1, "default": 3},
            {"key": "height_m", "label": "Boom height", "unit": "m", "min": 2, "max": 60, "step": 0.5, "default": 12},
            {"key": "spacing_wl", "label": "Element spacing", "unit": "λ", "min": 0.08, "max": 0.40, "step": 0.005, "default": 0.20},
            {"key": "reflector_wl", "label": "Reflector length", "unit": "λ", "min": 0.44, "max": 0.56, "step": 0.001, "default": 0.495},
            {"key": "driven_wl", "label": "Driven length", "unit": "λ", "min": 0.42, "max": 0.52, "step": 0.001, "default": 0.480},
            {"key": "director_wl", "label": "Director length", "unit": "λ", "min": 0.36, "max": 0.48, "step": 0.001, "default": 0.440},
        ],
    },
    "custom": {
        "label": "Custom",
        "blurb": "Build your own from straight wires. Wires connect where they share a point at exactly the same position.",
        "params": [
            {"key": "scale_pct", "label": "Scale all lengths", "unit": "%", "min": 50, "max": 200, "step": 0.5, "default": 100},
        ],
    },
}

MAX_CUSTOM_WIRES = 40
MAX_CUSTOM_POINTS = 40      # per wire
MAX_CUSTOM_TOTAL = 160
MAX_WIRE_SEGMENTS = 100     # per wire, when the user sets the count
WIRE_RADIUS_MM = (0.1, 25.0)
COORD_LIMIT = 100.0         # metres, each axis

TEMPLATES = [
    ("dipole", "Dipole"),
    ("inverted_v", "Inverted V"),
    ("vertical", "Vertical"),
    ("yagi", "Yagi"),
    ("loop", "Square loop"),
    ("inverted_l", "Inverted L"),
]


def seg_count(length: float, lam: float, minimum: int = 10) -> int:
    n = max(minimum, int(math.ceil(length / (lam / SEGMENTS_PER_WAVELENGTH))))
    return n + (n % 2)  # even, so a centre node exists


def _rotate(pts: np.ndarray, rot_deg: float) -> np.ndarray:
    r = math.radians(rot_deg)
    c, s = math.cos(r), math.sin(r)
    out = pts.copy()
    out[:, 0] = pts[:, 0] * c + pts[:, 1] * s
    out[:, 1] = -pts[:, 0] * s + pts[:, 1] * c
    return out


def _line(p0, p1, n):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    return p0[None, :] + np.linspace(0, 1, n + 1)[:, None] * (p1 - p0)[None, :]


def build(kind: str, p: dict, design_hz: float, radius: float, rotation_deg: float,
          custom: dict | None = None, has_ground: bool = True):
    """Return (wires, feed(wire,node), dimensions, notes)."""
    lam = C0 / design_hz
    dims: list[dict] = []
    notes: list[str] = []

    if kind == "custom":
        return build_custom(custom, p["scale_pct"], lam, radius, rotation_deg, has_ground)

    if kind == "dipole":
        L = p["length_pct"] / 100.0 * lam / 2.0
        n = seg_count(L, lam)
        pts = _line((-L / 2, 0, p["height_m"]), (L / 2, 0, p["height_m"]), n)
        wires = [Wire(_rotate(pts, rotation_deg), radius)]
        feed = (0, n // 2)
        dims.append({"label": "Wire length", "m": L})
        min_z = p["height_m"]

    elif kind == "inverted_v":
        L = p["length_pct"] / 100.0 * lam / 2.0
        leg = L / 2.0
        half = math.radians(p["angle_deg"]) / 2.0
        run, drop = leg * math.sin(half), leg * math.cos(half)
        apex = p["apex_m"]
        if apex - drop < max(0.3, 5 * radius):
            raise ValueError(
                f"The ends of the inverted V would be {apex - drop:.1f} m high. "
                "Raise the apex or widen the angle between the legs.")
        nleg = max(5, int(math.ceil(leg / (lam / SEGMENTS_PER_WAVELENGTH))))
        left = _line((-run, 0, apex - drop), (0, 0, apex), nleg)
        right = _line((0, 0, apex), (run, 0, apex - drop), nleg)
        pts = np.vstack([left, right[1:]])
        wires = [Wire(_rotate(pts, rotation_deg), radius)]
        feed = (0, nleg)
        dims.append({"label": "Total wire length", "m": L})
        dims.append({"label": "End height", "m": apex - drop})
        min_z = apex - drop

    elif kind == "vertical":
        L = p["length_pct"] / 100.0 * lam / 4.0
        n = seg_count(L, lam, minimum=8)
        pts = _line((0, 0, 0), (0, 0, L), n)
        wires = [Wire(pts, radius, ground_start=True)]
        feed = (0, 0)
        dims.append({"label": "Height", "m": L})
        notes.append("The vertical is modelled as if it has a good radial system; "
                     "ground-system losses are not included.")
        min_z = 0.0

    elif kind == "yagi":
        n_el = int(round(p["elements"]))
        sp = p["spacing_wl"] * lam
        h = p["height_m"]
        spec = [("Reflector", -sp, p["reflector_wl"]), ("Driven", 0.0, p["driven_wl"])]
        spec += [(f"Director {i}", i * sp, p["director_wl"]) for i in range(1, n_el - 1)]
        wires, feed = [], None
        for idx, (name, y, frac) in enumerate(spec):
            length = frac * lam
            n = seg_count(length, lam, minimum=14)
            pts = _line((-length / 2, y, h), (length / 2, y, h), n)
            wires.append(Wire(_rotate(pts, rotation_deg), radius))
            if name == "Driven":
                feed = (idx, n // 2)
            dims.append({"label": name, "m": length, "pos_m": y})
        min_z = h
    else:
        raise ValueError(f"Unknown antenna type '{kind}'.")

    if kind != "vertical" and min_z < max(0.3, 5 * radius):
        raise ValueError("The antenna is too close to the ground for the model.")
    return wires, feed, dims, notes, min_z


def validate_params(kind: str, raw: dict) -> dict:
    """Clamp-check parameters against the spec; raise ValueError on bad input."""
    if kind not in ANTENNAS:
        raise ValueError(f"Unknown antenna type '{kind}'.")
    out = {}
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("Antenna parameters must be an object.")
    for spec in ANTENNAS[kind]["params"]:
        v = raw.get(spec["key"], spec["default"])
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise ValueError(f"{spec['label']} must be a number.")
        if v < spec["min"] or v > spec["max"]:
            raise ValueError(f"{spec['label']} must be between {spec['min']} and {spec['max']}{spec['unit']}.")
        out[spec["key"]] = float(v)
    return out


# --------------------------------------------------------------------------
# Custom antennas
# --------------------------------------------------------------------------
def _coord(v, where: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(f"{where} must be a number.")
    if abs(v) > COORD_LIMIT:
        raise ValueError(f"{where} must be between -{COORD_LIMIT:g} and {COORD_LIMIT:g} m.")
    return float(v)


def validate_custom(raw) -> dict:
    """Check the wire list from the client.

    Returns {'wires': [[(x,y,z), ...], ...], 'feed': (wire, point), 'radii': [m or None], 'segs': [n or None]}.
    The feed is given either as a vertex ({"wire", "point"}) or as a position along a wire
    ({"wire", "pos"}, 0 to 1 of its length); a position that falls between vertices adds a vertex there.
    """
    if not isinstance(raw, dict):
        raise ValueError("A custom antenna needs wires.")
    wires_raw = raw.get("wires")
    if not isinstance(wires_raw, list) or not wires_raw:
        raise ValueError("A custom antenna needs at least one wire.")
    if len(wires_raw) > MAX_CUSTOM_WIRES:
        raise ValueError(f"A custom antenna can have at most {MAX_CUSTOM_WIRES} wires.")
    wires, radii, segs, total = [], [], [], 0
    for wi, w in enumerate(wires_raw, 1):
        pts_raw = w.get("points") if isinstance(w, dict) else None
        if not isinstance(pts_raw, list) or len(pts_raw) < 2:
            raise ValueError(f"Wire {wi} needs at least two points.")
        if len(pts_raw) > MAX_CUSTOM_POINTS:
            raise ValueError(f"Wire {wi} can have at most {MAX_CUSTOM_POINTS} points.")
        total += len(pts_raw)
        pts = []
        for pi, p in enumerate(pts_raw, 1):
            if not isinstance(p, (list, tuple)) or len(p) != 3:
                raise ValueError(f"Point {pi} of wire {wi} needs x, y and z.")
            pts.append(tuple(_coord(v, f"Point {pi} of wire {wi}, {ax}") for v, ax in zip(p, "xyz")))
        wires.append(pts)
        r = w.get("radius_mm")
        if r is None:
            radii.append(None)
        else:
            if isinstance(r, bool) or not isinstance(r, (int, float)) or not math.isfinite(r) \
                    or not WIRE_RADIUS_MM[0] <= r <= WIRE_RADIUS_MM[1]:
                raise ValueError(f"Wire {wi} radius must be from {WIRE_RADIUS_MM[0]:g} to {WIRE_RADIUS_MM[1]:g} mm.")
            radii.append(float(r) / 1000.0)
        n = w.get("segments")
        if n is None or n == 0:
            segs.append(None)
        else:
            if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= MAX_WIRE_SEGMENTS:
                raise ValueError(f"Wire {wi} segments must be a whole number from 1 to {MAX_WIRE_SEGMENTS}.")
            segs.append(n)
    if total > MAX_CUSTOM_TOTAL:
        raise ValueError(f"A custom antenna can have at most {MAX_CUSTOM_TOTAL} points in total.")
    feed = raw.get("feed")
    if not isinstance(feed, dict):
        raise ValueError("Choose where the antenna is fed.")
    fw = feed.get("wire")
    if isinstance(fw, bool) or not isinstance(fw, int) or not (0 <= fw < len(wires)):
        raise ValueError("The feed point is not on one of the wires.")
    if "point" in feed and feed.get("point") is not None:
        fp = feed["point"]
        if isinstance(fp, bool) or not isinstance(fp, int) or not (0 <= fp < len(wires[fw])):
            raise ValueError("The feed point is not on one of the wires.")
    else:
        pos = feed.get("pos")
        if isinstance(pos, bool) or not isinstance(pos, (int, float)) or not math.isfinite(pos) or not 0 <= pos <= 1:
            raise ValueError("The source position must be from 0 to 100 % along its wire.")
        fp = _vertex_at(wires[fw], float(pos))
    return {"wires": wires, "feed": (fw, fp), "radii": radii, "segs": segs}


def _vertex_at(pts: list, pos: float) -> int:
    """Index of the vertex at fraction `pos` of the polyline's length, adding one when needed."""
    arr = np.array(pts, dtype=float)
    lens = np.linalg.norm(np.diff(arr, axis=0), axis=1)
    total = float(lens.sum())
    if total < 1e-9:
        return 0
    target = pos * total
    cum = np.concatenate([[0.0], np.cumsum(lens)])
    for i, c in enumerate(cum):
        if abs(c - target) <= 1e-6 * max(1.0, total):
            return i
    k = int(np.searchsorted(cum, target)) - 1
    t = (target - cum[k]) / lens[k]
    pts.insert(k + 1, tuple(float(v) for v in arr[k] + t * (arr[k + 1] - arr[k])))
    return k + 1


def _share_segments(lengths: list, total: int) -> list:
    """Split `total` segments over the pieces of a wire in proportion to length (each gets at least one)."""
    n = len(lengths)
    total = max(total, n)
    s = sum(lengths) or 1.0
    raw = [total * l / s for l in lengths]
    out = [max(1, int(r)) for r in raw]
    order = sorted(range(n), key=lambda i: raw[i] - int(raw[i]), reverse=True)
    i = 0
    while sum(out) < total:
        out[order[i % n]] += 1
        i += 1
    return out


def build_custom(custom: dict, scale_pct: float, lam: float, radius: float, rotation_deg: float, has_ground: bool):
    """Scale, rotate and subdivide the user's wires. The feed point stays a vertex of its wire."""
    if not isinstance(custom, dict) or "wires" not in custom:
        raise ValueError("A custom antenna needs wires.")
    raw = [np.array(w, dtype=float) for w in custom["wires"]]
    radii = custom.get("radii") or [None] * len(raw)
    segs = custom.get("segs") or [None] * len(raw)
    fw, fp = custom["feed"]
    zmin = min(float(w[:, 2].min()) for w in raw)
    origin = np.array([raw[fw][fp][0], raw[fw][fp][1], zmin])
    s = scale_pct / 100.0
    pts_all = [_rotate(origin + s * (w - origin), rotation_deg) for w in raw]

    touches = False
    if has_ground:
        for wi, w in enumerate(pts_all, 1):
            min_height = max(0.3, 5 * (radii[wi - 1] or radius))
            for pi, p in enumerate(w, 1):
                if p[2] < -1e-9:
                    raise ValueError(f"Point {pi} of wire {wi} is below the ground. Heights must be 0 or more.")
                if abs(p[2]) <= 1e-9:
                    touches = True
                elif p[2] < min_height:
                    raise ValueError(f"Point {pi} of wire {wi} is only {p[2]:.2f} m high. "
                                     f"Use 0 to touch the ground, or at least {min_height:.1f} m.")
            for k in range(len(w) - 1):
                if w[k][2] < min_height and w[k + 1][2] < min_height:
                    raise ValueError(f"Wire {wi} runs along the ground between points {k + 1} and {k + 2}. "
                                     f"Lift it to at least {min_height:.1f} m.")

    seg_len = lam / SEGMENTS_PER_WAVELENGTH
    wires, dims, vertex_nodes = [], [], []
    for wi, w in enumerate(pts_all, 1):
        rad = radii[wi - 1] or radius
        want = segs[wi - 1]
        piece = [float(np.linalg.norm(w[k + 1] - w[k])) for k in range(len(w) - 1)]
        alloc = _share_segments(piece, want) if want else None
        out = [w[0]]
        idx = [0]
        total = 0.0
        for k in range(len(w) - 1):
            a, b = w[k], w[k + 1]
            length = piece[k]
            if length < 1e-6:
                raise ValueError(f"Points {k + 1} and {k + 2} of wire {wi} are in the same place.")
            if length < 2 * rad:
                raise ValueError(f"Points {k + 1} and {k + 2} of wire {wi} are closer than the wire diameter.")
            if want:
                n = alloc[k]
            else:
                n = max(1, int(math.ceil(length / seg_len)))
            for j in range(1, n):
                out.append(a + (b - a) * (j / n))
            out.append(b)
            idx.append(len(out) - 1)
            total += length
        wires.append(Wire(np.array(out), rad))
        vertex_nodes.append(idx)
        dims.append({"label": f"Wire {wi} length", "m": total})

    notes = []
    if has_ground and touches:
        notes.append("A wire that touches the ground is modelled as if it has a good radial system; "
                     "ground-system losses are not included.")
    min_z = float(min(w.pts[:, 2].min() for w in wires))
    return wires, (fw, vertex_nodes[fw][fp]), dims, notes, min_z


# --------------------------------------------------------------------------
# Starting shapes for the custom editor
# --------------------------------------------------------------------------
def template(tid: str, params: dict | None, design_hz: float) -> dict:
    """Wires of a standard antenna as plain vertices, ready to edit. Unrotated."""
    lam = C0 / design_hz
    if tid in ("dipole", "inverted_v", "vertical", "yagi"):
        p = validate_params(tid, params)
        if tid == "dipole":
            L = p["length_pct"] / 100.0 * lam / 2.0
            h = p["height_m"]
            wires, feed = [[(-L / 2, 0, h), (0, 0, h), (L / 2, 0, h)]], (0, 1)
        elif tid == "inverted_v":
            leg = p["length_pct"] / 100.0 * lam / 4.0
            half = math.radians(p["angle_deg"]) / 2.0
            run, drop = leg * math.sin(half), leg * math.cos(half)
            top = p["apex_m"]
            wires, feed = [[(-run, 0, top - drop), (0, 0, top), (run, 0, top - drop)]], (0, 1)
        elif tid == "vertical":
            L = p["length_pct"] / 100.0 * lam / 4.0
            wires, feed = [[(0, 0, 0), (0, 0, L)]], (0, 0)
        else:
            n_el, sp, h = int(round(p["elements"])), p["spacing_wl"] * lam, p["height_m"]
            spec = [(-sp, p["reflector_wl"]), (0.0, p["driven_wl"])] + [(i * sp, p["director_wl"]) for i in range(1, n_el - 1)]
            wires = [[(-f * lam / 2, y, h), (0, y, h), (f * lam / 2, y, h)] for y, f in spec]
            feed = (1, 1)
    elif tid == "loop":
        side = LOOP_PERIMETER_WL * lam / 4.0
        h = 10.0
        wires = [[(-side / 2, 0, h), (0, 0, h), (side / 2, 0, h), (side / 2, 0, h + side),
                  (-side / 2, 0, h + side), (-side / 2, 0, h)]]
        feed = (0, 1)
    elif tid == "inverted_l":
        total = INVERTED_L_WL * lam
        vert = 0.55 * total
        wires, feed = [[(0, 0, 0), (0, 0, vert), (total - vert, 0, vert)]], (0, 0)
    else:
        raise ValueError(f"Unknown template '{tid}'.")
    r = lambda v: round(float(v), 3) + 0.0
    return {"wires": [{"points": [[r(c) for c in p] for p in w]} for w in wires],
            "feed": {"wire": feed[0], "point": feed[1]}}


LOOP_PERIMETER_WL = 1.056    # a thin-wire loop is resonant a little above one wavelength round
INVERTED_L_WL = 0.255        # total wire length of the inverted L, in wavelengths
