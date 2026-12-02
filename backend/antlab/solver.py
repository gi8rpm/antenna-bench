"""Thin-wire method-of-moments (MoM) antenna solver.

Formulation
-----------
* Mixed-potential electric-field integral equation, Galerkin testing.
* Piecewise-linear ("triangle") basis functions on wires made of straight
  segments, so wires may be bent (inverted-V) without special junction code.
* Delta-gap voltage source (1 V) at one node.
* Reduced thin-wire kernel: R = sqrt(|r - r'|^2 + a^2).
* The 1/R singular part of the kernel is integrated analytically, the smooth
  remainder (exp(-jkR) - 1)/R by Gauss-Legendre quadrature.
* Ground: none, perfect (image theory), or real ground using the image
  method with Fresnel reflection coefficients (reflection-coefficient
  approximation). The real-ground model is approximate for antennas lower
  than about 0.1 wavelength; it is not a Sommerfeld solution.

Time convention is exp(+j w t); fields use exp(-jkR).
All lengths in metres, frequencies in Hz.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import numpy as np

C0 = 299_792_458.0
MU0 = 4e-7 * np.pi
EPS0 = 1.0 / (MU0 * C0 ** 2)
ETA0 = MU0 * C0

# id -> (label, relative permittivity, conductivity S/m); None = special case
GROUNDS = {
    "free": ("Free space", None, None),
    "perfect": ("Perfect ground", None, None),
    "seawater": ("Sea water", 80.0, 5.0),
    "good": ("Good (wet soil)", 20.0, 0.020),
    "average": ("Average soil", 13.0, 0.005),
    "poor": ("Poor (dry soil)", 4.0, 0.001),
    "city": ("City / rocky", 3.0, 0.0005),
}


@dataclass
class Ground:
    kind: str  # "perfect" | "real"
    eps_r: float = 0.0
    sigma: float = 0.0


def ground_from_id(gid: str) -> Optional[Ground]:
    if gid not in GROUNDS:
        raise ValueError(f"Unknown ground type '{gid}'.")
    if gid == "free":
        return None
    if gid == "perfect":
        return Ground("perfect")
    _, eps, sig = GROUNDS[gid]
    return Ground("real", eps, sig)


@dataclass
class Wire:
    """A polyline of straight segments. `pts` has n+1 nodes for n segments."""
    pts: np.ndarray
    radius: float
    ground_start: bool = False  # first node touches ground; current flows into it
    ground_end: bool = False
    res_per_m: float = 0.0      # distributed resistance (ohm per metre); lossy wire


def gauss01(n: int):
    x, w = np.polynomial.legendre.leggauss(n)
    return (x + 1.0) / 2.0, w / 2.0


class Geometry:
    """Segments, merged nodes and basis functions for a set of wires.

    Nodes that share a position (to one micrometre) are one node, so wires
    connect wherever they share a point. A node where two segments meet carries
    one basis function. A junction of d >= 3 segments carries d - 1 of them,
    each sending current in through the first segment and out through another,
    which keeps current conserved there. The end of a wire that touches the
    ground carries a basis function for the current flowing into the ground.

    A basis function is a signed combination of "half" functions: half 2*s is
    the triangle that is 1 at the start of segment s, half 2*s+1 the one that is
    1 at its end. B (2S x n_basis) holds the signs.
    """

    def __init__(self, wires: list[Wire], feed: tuple[int, int], auto_ground: bool = False):
        A, Bp, rad, seg_wire = [], [], [], []
        ids: dict = {}
        xyz: list = []
        n0: list = []
        n1: list = []
        wire_nodes: list = []

        def node_id(p):
            key = (round(float(p[0]), 6) + 0.0, round(float(p[1]), 6) + 0.0, round(float(p[2]), 6) + 0.0)
            if key not in ids:
                ids[key] = len(xyz)
                xyz.append((float(p[0]), float(p[1]), float(p[2])))
            return ids[key]

        for wi, w in enumerate(wires):
            pts = np.asarray(w.pts, dtype=float)
            if pts.ndim != 2 or pts.shape[1] != 3 or len(pts) < 2:
                raise ValueError("Each wire needs at least two 3-D points.")
            nid = [node_id(p) for p in pts]
            wire_nodes.append(nid)
            A.append(pts[:-1])
            Bp.append(pts[1:])
            rad += [w.radius] * (len(pts) - 1)
            seg_wire += [wi] * (len(pts) - 1)
            n0 += nid[:-1]
            n1 += nid[1:]

        self.wires = wires
        self.A = np.vstack(A)
        self.B_end = np.vstack(Bp)
        vec = self.B_end - self.A
        self.L = np.linalg.norm(vec, axis=1)
        if np.any(self.L < 1e-6) or any(a == b for a, b in zip(n0, n1)):
            raise ValueError("Zero-length wire segment.")
        self.t = vec / self.L[:, None]
        self.a = np.array(rad, dtype=float)
        self.R = np.concatenate([np.full(len(w.pts) - 1, float(w.res_per_m)) for w in wires])
        if np.any(self.L < 2.0 * self.a):
            raise ValueError("Wire segments are shorter than the wire diameter; "
                             "use a thinner wire or fewer segments.")
        self.S = len(self.L)
        self.n_nodes = len(xyz)
        self.node_xyz = np.array(xyz)
        self.seg_n0 = np.array(n0)
        self.seg_n1 = np.array(n1)
        self.seg_wire = np.array(seg_wire)

        ents: list = [[] for _ in range(self.n_nodes)]
        for s_ in range(self.S):
            ents[n0[s_]].append((s_, "start"))
            ents[n1[s_]].append((s_, "end"))
        self.node_wires = [{seg_wire[s_] for s_, _ in e} for e in ents]

        ground: set = set()
        for wi, w in enumerate(wires):
            if w.ground_start:
                ground.add(wire_nodes[wi][0])
            if w.ground_end:
                ground.add(wire_nodes[wi][-1])
        if auto_ground:
            for k in range(self.n_nodes):
                if len(ents[k]) == 1 and abs(xyz[k][2]) <= 1e-9:
                    ground.add(k)
        ground = {k for k in ground if len(ents[k]) == 1}

        def half(s_, role):
            return 2 * s_ + (0 if role == "start" else 1)

        bases: list = []
        node_bases: dict = {}
        for k in range(self.n_nodes):
            e = ents[k]
            node_bases[k] = []
            if len(e) == 1:
                if k in ground:
                    node_bases[k].append(len(bases))
                    bases.append([(half(*e[0]), 1.0)])
            else:
                r_s, r_role = e[0]
                c_in = 1.0 if r_role == "end" else -1.0
                for o_s, o_role in e[1:]:
                    c_out = 1.0 if o_role == "start" else -1.0
                    node_bases[k].append(len(bases))
                    bases.append([(half(r_s, r_role), c_in), (half(o_s, o_role), c_out)])

        self.n_basis = len(bases)
        self.B = np.zeros((2 * self.S, self.n_basis))
        for j, terms in enumerate(bases):
            for h, c in terms:
                self.B[h, j] = c

        if not (0 <= feed[0] < len(wires)) or not (0 <= feed[1] < len(wire_nodes[feed[0]])):
            raise ValueError("The feed point is not on a wire.")
        feed_node = wire_nodes[feed[0]][feed[1]]
        if len(node_bases[feed_node]) != 1:
            raise ValueError("The feed point must be where exactly two wire segments meet, "
                             "or at the end of a wire that touches the ground.")
        self.feed_basis = node_bases[feed_node][0]
        self.has_ground_contact = bool(ground)

    @property
    def min_z(self) -> float:
        return float(self.node_xyz[:, 2].min())

    def near_misses(self, tol: float):
        """Pairs of wires that have points closer than tol without sharing a node."""
        out = set()
        n = self.n_nodes
        for i in range(n):
            d = np.linalg.norm(self.node_xyz[i + 1:] - self.node_xyz[i], axis=1)
            for off in np.nonzero(d < tol)[0]:
                j = i + 1 + int(off)
                if not (self.node_wires[i] & self.node_wires[j]):
                    for wa in self.node_wires[i]:
                        for wb in self.node_wires[j]:
                            out.add((min(wa, wb), max(wa, wb)))
        return sorted(out)


# --------------------------------------------------------------------------
# Ground reflection coefficients
# --------------------------------------------------------------------------
def fresnel(ground: Ground, f: float, cos_t: np.ndarray):
    """Return (R_h, R_v) for incidence angle theta from the vertical.

    Sign convention: PEC gives R_h = -1, R_v = +1, i.e. the image of a
    horizontal current element is reversed and the image of a vertical element
    points the same way, each scaled by these coefficients.
    """
    cos_t = np.asarray(cos_t, dtype=float)
    if ground.kind == "perfect":
        return -np.ones_like(cos_t, dtype=complex), np.ones_like(cos_t, dtype=complex)
    w = 2 * np.pi * f
    eps_c = ground.eps_r - 1j * ground.sigma / (w * EPS0)
    sin2 = 1.0 - cos_t ** 2
    root = np.sqrt(eps_c - sin2)
    rh = (cos_t - root) / (cos_t + root)
    rv = (eps_c * cos_t - root) / (eps_c * cos_t + root)
    return rh, rv


# --------------------------------------------------------------------------
# Impedance matrix
# --------------------------------------------------------------------------
_FLIP = np.array([1.0, 1.0, -1.0])


def _image_coeff(geom: Geometry, f: float, ground: Ground) -> np.ndarray:
    """Complex image-current factor c[s,u] on the mirrored tangent.

    PEC: c = -1. Real ground: horizontal part uses R_h, vertical part -R_v,
    evaluated at the incidence angle of the centre-to-image-centre ray.
    """
    S = geom.S
    if ground.kind == "perfect":
        return -np.ones((S, S), dtype=complex)
    C = 0.5 * (geom.A + geom.B_end)
    d = C[:, None, :] - (C * _FLIP)[None, :, :]
    dist = np.linalg.norm(d, axis=2)
    cos_t = np.clip(d[:, :, 2] / np.maximum(dist, 1e-12), 0.0, 1.0)
    rh, rv = fresnel(ground, f, cos_t)
    tz2 = (geom.t[:, 2] ** 2)[None, :]
    return (1.0 - tz2) * rh - tz2 * rv


def _pass(geom: Geometry, f: float, mirror: bool, ground: Optional[Ground],
          nq_o: int, nq_i: int) -> np.ndarray:
    """Half-function impedance contribution of the real (or mirrored) sources."""
    w = 2.0 * np.pi * f
    k = w / C0
    A, t, L, a, S = geom.A, geom.t, geom.L, geom.a, geom.S
    Au = A * _FLIP if mirror else A
    tu = t * _FLIP if mirror else t
    xo, wo = gauss01(nq_o)
    xi, wi = gauss01(nq_i)
    Q = Au[:, None, :] + (xi[None, :, None] * L[:, None, None]) * tu[:, None, :]  # (U,Qi,3)
    cmat = _image_coeff(geom, f, ground) if mirror else None

    M = np.zeros((2, 2, S, S), dtype=complex)
    chunk = max(1, int(1_500_000 // (nq_o * S * nq_i)))
    a2 = (a ** 2)[None, None, :]
    da = (-1.0, 1.0)
    vec_k = 1j * w * MU0
    sc_k = -1j / (w * EPS0)

    for s0 in range(0, S, chunk):
        s1 = min(S, s0 + chunk)
        P = A[s0:s1, None, :] + xo[None, :, None] * (L[s0:s1, None, None] * t[s0:s1, None, :])
        d = P[:, :, None, :] - Au[None, None, :, :]                    # (Sc,Qo,U,3)
        l0 = np.einsum("squi,ui->squ", d, tu)
        rho2 = np.maximum(np.einsum("squi,squi->squ", d, d) - l0 ** 2, 0.0) + a2
        rho = np.sqrt(rho2)
        Lu = L[None, None, :]
        j0 = np.arcsinh((Lu - l0) / rho) + np.arcsinh(l0 / rho)
        r_end = np.sqrt((Lu - l0) ** 2 + rho2)
        r_st = np.sqrt(l0 ** 2 + rho2)
        j1 = ((r_end - r_st) + l0 * j0) / Lu                          # weight l'/L
        j0 = j0 - j1                                                  # weight 1 - l'/L

        dd = P[:, :, None, None, :] - Q[None, None, :, :, :]          # (Sc,Qo,U,Qi,3)
        R = np.sqrt(np.einsum("squji,squji->squj", dd, dd) + a2[..., None])
        fk = (np.exp(-1j * k * R) - 1.0) / R
        K0 = Lu * np.einsum("squj,j->squ", fk, wi * (1.0 - xi))
        K1 = Lu * np.einsum("squj,j->squ", fk, wi * xi)

        J0 = (j0 + K0) / (4.0 * np.pi)
        J1 = (j1 + K1) / (4.0 * np.pi)

        Ls = L[s0:s1, None]
        wphi = (wo * (1.0 - xo), wo * xo)
        Jb = (J0, J1)
        H = [[Ls * np.einsum("q,squ->su", wphi[ia], Jb[ib]) for ib in (0, 1)] for ia in (0, 1)]
        Hsc = np.einsum("q,squ->su", wo, J0 + J1) / L[None, :]
        tt = t[s0:s1] @ tu.T
        for ia in (0, 1):
            for ib in (0, 1):
                blk = vec_k * tt * H[ia][ib] + sc_k * da[ia] * da[ib] * Hsc
                if cmat is not None:
                    blk = blk * cmat[s0:s1]
                M[ia, ib, s0:s1] = blk

    return np.transpose(M, (2, 0, 3, 1)).reshape(2 * S, 2 * S)


def impedance_matrix(geom: Geometry, f: float, ground: Optional[Ground],
                     nq_o: int = 8, nq_i: int = 6) -> np.ndarray:
    H = _pass(geom, f, False, None, nq_o, nq_i)
    if ground is not None:
        H = H + _pass(geom, f, True, ground, nq_o, nq_i)
    Z = geom.B.T @ H @ geom.B
    if np.any(geom.R > 0.0):
        # Resistive loading: integral of R' * f_i * f_j over each segment, for the two
        # triangle halves (2 on the diagonal, 1 off it, times R' L / 6).
        c = geom.R * geom.L / 6.0
        M = np.zeros((2 * geom.S, 2 * geom.S))
        idx = np.arange(geom.S)
        M[2 * idx, 2 * idx] = 2.0 * c
        M[2 * idx + 1, 2 * idx + 1] = 2.0 * c
        M[2 * idx, 2 * idx + 1] = c
        M[2 * idx + 1, 2 * idx] = c
        Z = Z + geom.B.T @ M @ geom.B
    return Z


def solve(geom: Geometry, f: float, ground: Optional[Ground],
          nq_o: int = 8, nq_i: int = 6):
    """Solve with 1 V at the feed. Returns (half-function currents, z_in)."""
    if ground is None and geom.has_ground_contact:
        raise ValueError("A wire touching ground needs a ground type other than free space.")
    if ground is not None and geom.min_z < -1e-9:
        raise ValueError("Part of the antenna is below ground.")
    Z = impedance_matrix(geom, f, ground, nq_o, nq_i)
    V = np.zeros(geom.n_basis, dtype=complex)
    V[geom.feed_basis] = 1.0
    I = np.linalg.solve(Z, V)
    return geom.B @ I, complex(1.0 / I[geom.feed_basis])


# --------------------------------------------------------------------------
# Far field
# --------------------------------------------------------------------------
_GL3_X, _GL3_W = gauss01(3)


def _sources(geom: Geometry, Inode: np.ndarray):
    I0 = Inode[0::2]
    I1 = Inode[1::2]
    xi = _GL3_X[None, :]
    pos = geom.A[:, None, :] + (xi * geom.L[:, None])[:, :, None] * geom.t[:, None, :]
    cur = I0[:, None] * (1.0 - xi) + I1[:, None] * xi                   # (S,3)
    mom = (cur * (geom.L[:, None] * _GL3_W[None, :]))[:, :, None] * geom.t[:, None, :]
    return pos.reshape(-1, 3), mom.reshape(-1, 3)


def radiation_intensity(geom: Geometry, Inode: np.ndarray, f: float,
                        ground: Optional[Ground],
                        theta_deg: np.ndarray, bearing_deg: np.ndarray) -> np.ndarray:
    """Radiation intensity U (W/sr) for 1 V drive, on the given directions.

    theta is the polar angle from the zenith, bearing is the compass bearing
    (0 = +y = north, 90 = +x = east). Arrays must have equal shape.
    With ground, theta must be <= 90 degrees.
    """
    k = 2 * np.pi * f / C0
    th = np.deg2rad(np.asarray(theta_deg, float)).ravel()
    br = np.deg2rad(np.asarray(bearing_deg, float)).ravel()
    if ground is not None and np.any(th > np.pi / 2 + 1e-9):
        raise ValueError("Ground-plane patterns are only defined above the horizon.")
    rhat = np.stack([np.sin(th) * np.sin(br), np.sin(th) * np.cos(br), np.cos(th)], axis=1)
    that = np.stack([np.cos(th) * np.sin(br), np.cos(th) * np.cos(br), -np.sin(th)], axis=1)
    bhat = np.stack([np.cos(br), -np.sin(br), np.zeros_like(br)], axis=1)

    pos, mom = _sources(geom, Inode)
    N = np.exp(1j * k * (rhat @ pos.T)) @ mom                          # (D,3)
    if ground is not None:
        rh, rv = fresnel(ground, f, np.cos(th))
        Nm = np.exp(1j * k * (rhat @ (pos * _FLIP).T)) @ mom
        N = N + Nm * np.stack([rh, rh, rv], axis=1)
    n_perp2 = np.abs(np.sum(N * that, axis=1)) ** 2 + np.abs(np.sum(N * bhat, axis=1)) ** 2
    U = ETA0 * k ** 2 * n_perp2 / (32.0 * np.pi ** 2)
    return U.reshape(np.shape(theta_deg))


def gain_from_intensity(U: np.ndarray, zin: complex) -> np.ndarray:
    """Power gain over isotropic referenced to input power (1 V drive)."""
    p_in = 0.5 * (1.0 / zin).real
    return 4.0 * np.pi * U / p_in


def radiation_efficiency(geom: Geometry, Inode, f, ground, zin: complex,
                         dtheta: float = 2.0, dphi: float = 4.0) -> float:
    """Radiated power divided by input power (accounts for ground loss)."""
    tmax = 90.0 if ground is not None else 180.0
    th = np.arange(0.0, tmax + 1e-9, dtheta)
    br = np.arange(0.0, 360.0, dphi)
    TH, BR = np.meshgrid(th, br, indexing="ij")
    G = gain_from_intensity(radiation_intensity(geom, Inode, f, ground, TH, BR), zin)
    wts = np.sin(np.deg2rad(th)) * np.deg2rad(dtheta)
    wts[0] *= 0.5
    wts[-1] *= 0.5
    return float(np.sum(G * wts[:, None]) * np.deg2rad(dphi) / (4.0 * np.pi))
