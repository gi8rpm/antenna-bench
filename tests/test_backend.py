"""Backend tests. Run:  python -m unittest discover -s tests -v   (from the project root)"""
import http.client
import json
import sys
import threading
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from antlab import antennas, server, simulate, solver  # noqa: E402
from antlab.solver import C0, Geometry, Wire, ground_from_id  # noqa: E402

F = 14.175e6
LAM = C0 / F
A = LAM * 0.001
PEC = ground_from_id("perfect")


def dipole(frac, n, h, a=A):
    L = frac * LAM
    pts = np.stack([np.linspace(-L / 2, L / 2, n + 1), np.zeros(n + 1), np.full(n + 1, h)], 1)
    return Geometry([Wire(pts, a)], (0, n // 2))


def monopole(frac, n, a=A):
    pts = np.stack([np.zeros(n + 1), np.zeros(n + 1), np.linspace(0, frac * LAM, n + 1)], 1)
    return Geometry([Wire(pts, a, ground_start=True)], (0, 0))


def gain_db(geom, I, z, ground, theta, bearing, f=F):
    U = solver.radiation_intensity(geom, I, f, ground, np.atleast_1d(float(theta)), np.atleast_1d(float(bearing)))
    return float(10 * np.log10(solver.gain_from_intensity(U, z))[0])


class SolverPhysics(unittest.TestCase):
    def test_free_space_dipole(self):
        g = dipole(0.5, 30, 0.0)
        I, z = solver.solve(g, F, None)
        self.assertGreater(z.real, 70)
        self.assertLess(z.real, 95)
        self.assertGreater(z.imag, 30)                       # longer than resonant: inductive
        self.assertAlmostEqual(gain_db(g, I, z, None, 90, 0), 2.15, delta=0.1)
        self.assertLess(gain_db(g, I, z, None, 90, 90), -25)  # null along the wire axis
        self.assertAlmostEqual(solver.radiation_efficiency(g, I, F, None, z), 1.0, delta=0.01)

    def test_dipole_resonant_length(self):
        # for a/lambda = 0.001 the resonant length is about 0.475 lambda and R about 72 ohm
        zs = {f: solver.solve(dipole(f, 30, 0.0), F, None)[1] for f in (0.46, 0.48)}
        self.assertLess(zs[0.46].imag, 0)
        self.assertGreater(zs[0.48].imag, 0)
        z = solver.solve(dipole(0.475, 30, 0.0), F, None)[1]
        self.assertAlmostEqual(z.imag, 0, delta=6)
        self.assertGreater(z.real, 65)
        self.assertLess(z.real, 78)

    def test_quadrature_is_converged(self):
        g = dipole(0.48, 24, 0.5 * LAM)
        z1 = solver.solve(g, F, PEC, 6, 4)[1]
        z2 = solver.solve(g, F, PEC, 14, 10)[1]
        self.assertLess(abs(z1 - z2) / abs(z2), 2e-3)

    def test_segmentation_converges(self):
        z16 = solver.solve(dipole(0.48, 16, 0.5 * LAM), F, PEC)[1]
        z32 = solver.solve(dipole(0.48, 32, 0.5 * LAM), F, PEC)[1]
        self.assertLess(abs(z16 - z32) / abs(z32), 0.03)

    def test_matrix_is_symmetric(self):
        Z = solver.impedance_matrix(dipole(0.48, 20, 0.5 * LAM), F, PEC)
        self.assertLess(np.abs(Z - Z.T).max() / np.abs(Z).max(), 1e-9)

    def test_monopole_is_half_a_dipole_over_perfect_ground(self):
        zm = solver.solve(monopole(0.25, 15), F, PEC)[1]
        zd = solver.solve(dipole(0.5, 30, 10 * LAM), F, None)[1]
        self.assertLess(abs(zm - zd / 2) / abs(zm), 2e-3)

    def test_monopole_gain_and_energy_conservation(self):
        g = monopole(0.25, 15)
        I, z = solver.solve(g, F, PEC)
        self.assertAlmostEqual(gain_db(g, I, z, PEC, 90, 0), 5.16, delta=0.2)
        self.assertAlmostEqual(solver.radiation_efficiency(g, I, F, PEC, z), 1.0, delta=0.01)

    def test_horizontal_dipole_over_perfect_ground(self):
        g = dipole(0.48, 30, 0.5 * LAM)
        I, z = solver.solve(g, F, PEC)
        th = np.arange(0, 91, 1.0)
        G = [gain_db(g, I, z, PEC, t, 0) for t in th]
        self.assertAlmostEqual(max(G), 8.4, delta=0.4)
        self.assertAlmostEqual(90 - th[int(np.argmax(G))], 30, delta=3)
        self.assertAlmostEqual(solver.radiation_efficiency(g, I, F, PEC, z), 1.0, delta=0.01)

    def test_real_ground_is_lossy_and_ordered(self):
        g = dipole(0.48, 30, 0.5 * LAM)
        effs = {}
        for gid in ("perfect", "seawater", "average", "poor"):
            gr = ground_from_id(gid)
            I, z = solver.solve(g, F, gr)
            effs[gid] = solver.radiation_efficiency(g, I, F, gr, z)
        self.assertGreater(effs["perfect"], effs["seawater"])
        self.assertGreater(effs["seawater"], effs["average"])
        self.assertGreater(effs["average"], effs["poor"])
        self.assertLess(effs["average"], 0.95)

    def test_vertical_over_real_ground_has_no_horizon_radiation(self):
        g = monopole(0.25, 15)
        gr = ground_from_id("average")
        I, z = solver.solve(g, F, gr)
        peak = max(gain_db(g, I, z, gr, t, 0) for t in range(0, 90, 2))
        self.assertLess(gain_db(g, I, z, gr, 90, 0), peak - 20)
        elev = 90 - max(range(0, 90, 1), key=lambda t: gain_db(g, I, z, gr, t, 0))
        self.assertGreater(elev, 10)

    def test_input_validation(self):
        with self.assertRaises(ValueError):
            solver.solve(monopole(0.25, 15), F, None)       # touches ground, no ground
        with self.assertRaises(ValueError):
            Geometry([Wire(np.array([[0, 0, 1.0], [0, 0, 1.0]]), 0.001)], (0, 0))
        with self.assertRaises(ValueError):
            ground_from_id("moon dust")


def tmpl(tid, params=None, mhz=14.175):
    return simulate.template({"template": tid, "design_mhz": mhz, "params": params or {}})


class Simulation(unittest.TestCase):
    BASE = {"design_mhz": 14.175, "freq_mhz": 14.175,
            "sweep": {"start": 13.4, "stop": 15.0, "points": 9}, "ground": "average"}

    def req(self, **kw):
        r = {**self.BASE, **kw}
        if r.get("antenna") == "custom" and "custom" not in r:
            r["custom"] = tmpl("dipole")
        return r

    def test_all_antennas_return_complete_results(self):
        for kind in antennas.ANTENNAS:
            out = simulate.run(self.req(antenna=kind))
            self.assertEqual(len(out["sweep"]), 9)
            self.assertEqual(len(out["pattern"]["gain_dbi"]), len(out["pattern"]["theta"]))
            self.assertEqual(len(out["pattern"]["gain_dbi"][0]), len(out["pattern"]["bearing"]))
            s = out["summary"]
            self.assertTrue(-5 < s["gain_dbi"] < 25, (kind, s["gain_dbi"]))
            self.assertTrue(0 < s["efficiency"] <= 1)
            self.assertTrue(1 <= s["swr"] < 100)
            self.assertEqual(max(max(r) for r in out["pattern"]["gain_dbi"]) <= s["gain_dbi"] + 0.05, True)
            json.dumps(out)                                   # must be JSON-serialisable

    def test_yagi_has_more_gain_and_front_to_back_than_dipole(self):
        d = simulate.run(self.req(antenna="dipole", params={"height_m": 12}))["summary"]
        y = simulate.run(self.req(antenna="yagi", params={"height_m": 12, "elements": 3}))["summary"]
        self.assertGreater(y["gain_dbi"], d["gain_dbi"] + 3)
        self.assertGreater(y["front_to_back_db"], 8)
        self.assertTrue(y["directional"])
        self.assertAlmostEqual(y["bearing_deg"] % 360, 0, delta=6)   # beam points north at 0 rotation

    def test_rotation_turns_the_beam(self):
        y = simulate.run(self.req(antenna="yagi", rotation_deg=90))["summary"]
        self.assertAlmostEqual(y["bearing_deg"], 90, delta=6)

    def test_more_directors_more_gain(self):
        g = [simulate.run(self.req(antenna="yagi", params={"elements": n}))["summary"]["gain_dbi"] for n in (2, 3, 5)]
        self.assertLess(g[0], g[1])
        self.assertLess(g[1], g[2])

    def test_free_space_has_no_takeoff_angle(self):
        s = simulate.run(self.req(antenna="dipole", ground="free"))
        self.assertIsNone(s["summary"]["takeoff_deg"])
        self.assertAlmostEqual(s["summary"]["gain_dbi"], 2.15, delta=0.2)
        self.assertEqual(s["pattern"]["theta"][-1], 180.0)

    def test_vertical_is_omnidirectional(self):
        s = simulate.run(self.req(antenna="vertical"))
        self.assertFalse(s["summary"]["directional"])
        self.assertTrue(any("radial" in w for w in s["warnings"]))

    def test_tune_finds_resonance_for_every_antenna(self):
        for kind in antennas.ANTENNAS:
            t = simulate.tune(self.req(antenna=kind))
            self.assertLess(abs(t["zin"][1]), 3.0, (kind, t))
            out = simulate.run(self.req(antenna=kind, params={t["key"]: t["value"]}))
            self.assertLess(abs(out["summary"]["zin"][1]), 3.0, kind)

    def test_validation_errors(self):
        bad = [
            self.req(antenna="nope"),
            self.req(antenna="dipole", params={"height_m": 1000}),
            self.req(antenna="dipole", params={"height_m": "ten"}),
            self.req(antenna="dipole", params={"height_m": True}),
            self.req(antenna="dipole", ground="lava"),
            self.req(antenna="dipole", ground=7),
            self.req(antenna="vertical", ground="free"),
            self.req(antenna="dipole", freq_mhz=0.01),
            self.req(antenna="dipole", freq_mhz=float("nan")),
            self.req(antenna="dipole", sweep={"start": 15, "stop": 14}),
            self.req(antenna="dipole", z0=0),
            self.req(antenna="inverted_v", params={"apex_m": 4, "angle_deg": 60}),  # ends underground
            "not a dict",
        ]
        for r in bad:
            with self.assertRaises(ValueError, msg=str(r)[:80]):
                simulate.run(r)

    def test_swr_and_bandwidth_helpers(self):
        self.assertAlmostEqual(simulate._swr(50 + 0j, 50), 1.0)
        self.assertAlmostEqual(simulate._swr(100 + 0j, 50), 2.0)
        self.assertAlmostEqual(simulate._swr(25 + 0j, 50), 2.0)
        self.assertEqual(simulate._swr(0 + 0j, 50), 99.0)
        f = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
        lo, hi = simulate._bandwidth(f, np.array([3, 1.5, 1.2, 1.5, 3.0]))
        self.assertAlmostEqual(lo, 1.0 + 2.0 / 3.0)
        self.assertAlmostEqual(hi, 4.0 + 1.0 / 3.0)
        self.assertIsNone(simulate._bandwidth(f, np.array([3, 3, 3, 3, 3.0])))

    def test_meta(self):
        m = simulate.meta()
        self.assertTrue(any(b["id"] == "20m" for b in m["bands"]))
        for b in m["bands"]:
            self.assertLess(b["sweep_start"], b["start"])
            self.assertGreater(b["sweep_stop"], b["stop"])
        for a in m["antennas"]:
            for p in a["params"]:
                self.assertTrue(p["min"] <= p["default"] <= p["max"], (a["id"], p["key"]))


def line(p0, p1, n):
    p0, p1 = np.array(p0, float), np.array(p1, float)
    return p0 + np.linspace(0, 1, n + 1)[:, None] * (p1 - p0)


class Junctions(unittest.TestCase):
    def test_two_wires_meeting_equal_one_polyline_in_any_orientation(self):
        L, n = 0.48 * LAM, 30
        one = Geometry([Wire(line((-L / 2, 0, 0), (L / 2, 0, 0), n), A)], (0, n // 2))
        z1 = solver.solve(one, F, None)[1]
        both_from_centre = Geometry([Wire(line((0, 0, 0), (L / 2, 0, 0), n // 2), A),
                                     Wire(line((0, 0, 0), (-L / 2, 0, 0), n // 2), A)], (0, 0))
        end_to_start = Geometry([Wire(line((-L / 2, 0, 0), (0, 0, 0), n // 2), A),
                                 Wire(line((0, 0, 0), (L / 2, 0, 0), n // 2), A)], (0, n // 2))
        for g in (both_from_centre, end_to_start):
            self.assertLess(abs(solver.solve(g, F, None)[1] - z1) / abs(z1), 1e-9)

    def test_three_way_junction_conserves_current_and_power(self):
        feed, jn = (0, 0, 10.0), (0, 0, 10.0 - 0.1 * LAM)
        stem = Wire(np.vstack([line((0, 0, 10 + 0.12 * LAM), feed, 6), line(feed, jn, 8)[1:]]), A)
        arm1 = Wire(line(jn, (0.2 * LAM, 0, 10 - 0.3 * LAM), 12), A)
        arm2 = Wire(line(jn, (-0.2 * LAM, 0.05 * LAM, 10 - 0.3 * LAM), 12), A)
        g = Geometry([stem, arm1, arm2], (0, 6))
        I, z = solver.solve(g, F, None)
        node = g.seg_n1[len(stem.pts) - 2]
        net = sum(I[2 * s] for s in range(g.S) if g.seg_n0[s] == node) - \
            sum(I[2 * s + 1] for s in range(g.S) if g.seg_n1[s] == node)
        self.assertEqual(sum(1 for s in range(g.S) if node in (g.seg_n0[s], g.seg_n1[s])), 3)
        self.assertLess(abs(net), 1e-9 * np.abs(I).max())
        self.assertAlmostEqual(solver.radiation_efficiency(g, I, F, None, z), 1.0, delta=0.005)

    def test_square_loop_matches_theory(self):
        s, h, n = 1.0 * LAM / 4, 10.0, 12
        pts = np.vstack([line((-s / 2, 0, h), (0, 0, h), n // 2), line((0, 0, h), (s / 2, 0, h), n // 2)[1:],
                         line((s / 2, 0, h), (s / 2, 0, h + s), n)[1:], line((s / 2, 0, h + s), (-s / 2, 0, h + s), n)[1:],
                         line((-s / 2, 0, h + s), (-s / 2, 0, h), n)[1:]])
        g = Geometry([Wire(pts, A)], (0, n // 2))
        I, z = solver.solve(g, F, None)
        self.assertTrue(85 < z.real < 125, z)                          # about 100 ohm at one wavelength round
        self.assertAlmostEqual(gain_db(g, I, z, None, 90, 0), 3.1, delta=0.4)  # broadside, 3.1 dBi
        self.assertLess(gain_db(g, I, z, None, 90, 90), gain_db(g, I, z, None, 90, 0) - 3)   # weaker in the plane of the loop
        self.assertAlmostEqual(solver.radiation_efficiency(g, I, F, None, z), 1.0, delta=0.005)

    def test_nearby_points_merge_only_when_identical(self):
        a = Wire(line((0, 0, 5), (3, 0, 5), 6), A)
        b = Wire(line((3, 0, 5), (3, 3, 5), 6), A)             # shares the point (3,0,5)
        c = Wire(line((3, 0.01, 5), (6, 0, 5), 6), A)           # 1 cm away: separate
        g = Geometry([a, b, c], (0, 3))
        self.assertEqual(g.n_nodes, 7 + 7 + 7 - 1)      # three 6-segment wires, one shared point
        self.assertEqual(g.near_misses(0.05), [(0, 2), (1, 2)])
        self.assertEqual(g.near_misses(0.001), [])

    def test_feed_must_be_on_a_two_segment_point(self):
        stem = Wire(line((0, 0, 5), (0, 0, 8), 6), A)
        arm1 = Wire(line((0, 0, 8), (2, 0, 8), 4), A)
        arm2 = Wire(line((0, 0, 8), (-2, 0, 8), 4), A)
        with self.assertRaises(ValueError):
            Geometry([stem, arm1, arm2], (0, 6))               # the three-way junction itself
        with self.assertRaises(ValueError):
            Geometry([stem, arm1, arm2], (0, 0))               # a free end
        with self.assertRaises(ValueError):
            Geometry([stem], (3, 0))                           # no such wire


class Custom(unittest.TestCase):
    BASE = Simulation.BASE

    def run_custom(self, custom, **kw):
        return simulate.run({**self.BASE, "antenna": "custom", "custom": custom, **kw})

    def test_each_template_matches_its_preset(self):
        for kind, params in (("dipole", {}), ("inverted_v", {}), ("vertical", {}), ("yagi", {"elements": 3})):
            p = simulate.run({**self.BASE, "antenna": kind, "params": params})["summary"]
            c = self.run_custom(tmpl(kind, params))["summary"]
            self.assertAlmostEqual(c["zin"][0], p["zin"][0], delta=0.03 * p["zin"][0], msg=kind)
            self.assertAlmostEqual(c["zin"][1], p["zin"][1], delta=2.0, msg=kind)
            self.assertAlmostEqual(c["gain_dbi"], p["gain_dbi"], delta=0.1, msg=kind)
            self.assertAlmostEqual(c["takeoff_deg"], p["takeoff_deg"], delta=1.5, msg=kind)

    def test_every_template_solves_and_shapes_make_sense(self):
        for tid, _ in antennas.TEMPLATES:
            out = self.run_custom(tmpl(tid))
            self.assertTrue(0 < out["summary"]["efficiency"] <= 1, tid)
            json.dumps(out)
        loop_free = self.run_custom(tmpl("loop"), ground="free")["summary"]
        self.assertAlmostEqual(loop_free["gain_dbi"], 3.3, delta=0.4)
        self.assertAlmostEqual(loop_free["efficiency"], 1.0, delta=0.005)
        self.assertGreater(self.run_custom(tmpl("inverted_l"))["summary"]["gain_dbi"], 1.0)

    def test_scale_and_rotation(self):
        y = tmpl("yagi", {"elements": 3})
        base = self.run_custom(y)
        bigger = self.run_custom(y, params={"scale_pct": 110})
        self.assertGreater(bigger["geometry"]["dimensions"][0]["m"], base["geometry"]["dimensions"][0]["m"] * 1.09)
        self.assertEqual(bigger["geometry"]["feed"][2], base["geometry"]["feed"][2])      # height of the lowest point is kept
        turned = self.run_custom(y, rotation_deg=90)["summary"]
        self.assertAlmostEqual(turned["bearing_deg"], 90, delta=6)

    def test_tune_finds_resonance_for_a_loop_too(self):
        t = simulate.tune({**self.BASE, "antenna": "custom", "custom": tmpl("loop")})
        self.assertEqual(t["key"], "scale_pct")
        self.assertLess(abs(t["zin"][1]), 3.0)
        self.assertTrue(80 < t["value"] < 120)

    def test_junction_antenna_with_a_third_wire(self):
        # a dipole with a wire hanging from its middle is not allowed to feed at the junction, but can be fed beside it
        c = {"wires": [{"points": [[-5, 0, 12], [-0.5, 0, 12], [0, 0, 12], [5, 0, 12]]},
                       {"points": [[0, 0, 12], [0, 0, 8]]}], "feed": {"wire": 0, "point": 1}}
        out = self.run_custom(c)
        self.assertGreater(out["summary"]["gain_dbi"], 3)
        c["feed"] = {"wire": 0, "point": 2}
        with self.assertRaises(ValueError):
            self.run_custom(c)

    def test_ground_rules(self):
        def one(points, feed_point=1):
            return {"wires": [{"points": points}], "feed": {"wire": 0, "point": feed_point}}
        cases = {
            "below ground": one([[-5, 0, 10], [0, 0, 10], [5, 0, -1]]),
            "too low": one([[-5, 0, 10], [0, 0, 10], [5, 0, 0.1]]),
            "along the ground": one([[0, 0, 0], [3, 0, 0], [6, 0, 5]]),
            "same place": one([[-5, 0, 10], [0, 0, 10], [0, 0, 10]]),
        }
        for name, c in cases.items():
            with self.assertRaises(ValueError, msg=name):
                self.run_custom(c)
        # in free space the height rules do not apply, but touching ground is impossible
        free = one([[-5, 0, 0.1], [0, 0, 0.1], [5, 0, 0.1]])
        self.assertGreater(self.run_custom(free, ground="free")["summary"]["gain_dbi"], 1)
        with self.assertRaises(ValueError):
            self.run_custom(tmpl("vertical"), ground="free")

    def test_near_miss_warning(self):
        c = {"wires": [{"points": [[-5, 0, 12], [0, 0, 12], [5, 0, 12]]},
                       {"points": [[0, 0.003, 12], [0, 3, 12]]}], "feed": {"wire": 0, "point": 1}}
        out = self.run_custom(c)
        self.assertTrue(any("nearly touch" in w for w in out["warnings"]), out["warnings"])

    def test_validate_custom_rejects_bad_input(self):
        ok = {"wires": [{"points": [[0, 0, 5], [1, 0, 5]]}], "feed": {"wire": 0, "point": 0}}
        antennas.validate_custom(ok)
        bad = [
            None, [], {}, {"wires": []}, {"wires": "x", "feed": {}},
            {**ok, "wires": [{"points": [[0, 0, 5]]}]},                                   # one point
            {**ok, "wires": [{"points": [[0, 0], [1, 0]]}]},                              # two coordinates
            {**ok, "wires": [{"points": [[0, 0, "a"], [1, 0, 5]]}]},
            {**ok, "wires": [{"points": [[0, 0, True], [1, 0, 5]]}]},
            {**ok, "wires": [{"points": [[0, 0, float("nan")], [1, 0, 5]]}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [500, 0, 5]]}]},                      # too far
            {**ok, "wires": [{"points": [[0, 0, 5]] * 41}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]]}] * 41},
            {**ok, "wires": [{"points": [[i, 0, 5] for i in range(40)]}] * 5},            # 200 points in total
            {**ok, "feed": None}, {**ok, "feed": {"wire": 1, "point": 0}}, {**ok, "feed": {"wire": 0, "point": 2}},
            {**ok, "feed": {"wire": "0", "point": 0}}, {**ok, "feed": {"wire": 0, "point": True}},
            {**ok, "feed": {"wire": -1, "point": 0}},
            {**ok, "feed": {"wire": 0, "pos": 1.5}}, {**ok, "feed": {"wire": 0, "pos": -0.1}},
            {**ok, "feed": {"wire": 0}}, {**ok, "feed": {"wire": 0, "pos": True}},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "radius_mm": 0}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "radius_mm": 999}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "radius_mm": "2"}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "segments": 0.5}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "segments": 1000}]},
            {**ok, "wires": [{"points": [[0, 0, 5], [1, 0, 5]], "segments": -3}]},
        ]
        for b in bad:
            with self.assertRaises(ValueError, msg=str(b)[:70]):
                antennas.validate_custom(b)

    def test_source_position_along_a_wire_matches_a_vertex_feed(self):
        a = {"wires": [{"points": [[-5, 0, 12], [5, 0, 12]]}], "feed": {"wire": 0, "pos": 0.5}}
        b = {"wires": [{"points": [[-5, 0, 12], [0, 0, 12], [5, 0, 12]]}], "feed": {"wire": 0, "point": 1}}
        ra, rb = self.run_custom(a), self.run_custom(b)
        self.assertAlmostEqual(ra["summary"]["zin"][0], rb["summary"]["zin"][0], delta=0.01)
        self.assertAlmostEqual(ra["summary"]["gain_dbi"], rb["summary"]["gain_dbi"], delta=0.01)
        v = antennas.validate_custom(a)                       # a vertex was added at the middle
        self.assertEqual(len(v["wires"][0]), 3)
        self.assertEqual(v["feed"], (0, 1))
        end = antennas.validate_custom({**a, "feed": {"wire": 0, "pos": 1}})
        self.assertEqual(end["feed"], (0, 1))                 # the end vertex, nothing added
        off = antennas.validate_custom({**a, "feed": {"wire": 0, "pos": 0.25}})["wires"][0]
        self.assertAlmostEqual(off[1][0], -2.5, places=6)

    def test_per_wire_radius_and_segments(self):
        base = {"wires": [{"points": [[-5, 0, 12], [5, 0, 12]]}], "feed": {"wire": 0, "pos": 0.5}}
        thick = {"wires": [{"points": [[-5, 0, 12], [5, 0, 12]], "radius_mm": 12}], "feed": {"wire": 0, "pos": 0.5}}
        r0, r1 = self.run_custom(base), self.run_custom(thick)
        # a fatter wire has a lower reactance slope and a slightly shorter resonance
        self.assertNotEqual(r0["summary"]["zin"], r1["summary"]["zin"])
        self.assertEqual(r1["geometry"]["wires"][0]["radius"], 0.012)
        self.assertEqual(r0["geometry"]["wires"][0]["radius"], 0.001)
        few = {"wires": [{"points": [[-5, 0, 12], [5, 0, 12]], "segments": 21}], "feed": {"wire": 0, "pos": 0.5}}
        many = {"wires": [{"points": [[-5, 0, 12], [5, 0, 12]], "segments": 61}], "feed": {"wire": 0, "pos": 0.5}}
        rf, rm = self.run_custom(few), self.run_custom(many)
        self.assertEqual(len(rf["geometry"]["wires"][0]["points"]) - 1, 21)
        self.assertEqual(len(rm["geometry"]["wires"][0]["points"]) - 1, 61)
        self.assertAlmostEqual(rf["summary"]["zin"][0], rm["summary"]["zin"][0], delta=0.06 * rm["summary"]["zin"][0])

    def test_wire_below_the_ground_limit_uses_its_own_radius(self):
        c = {"wires": [{"points": [[-5, 0, 0.5], [5, 0, 0.5]], "radius_mm": 1}], "feed": {"wire": 0, "pos": 0.5}}
        self.run_custom(c)                                    # 0.5 m is fine for a thin wire
        c["wires"][0]["radius_mm"] = 25                      # 5 x 25 mm = 0.125 m < 0.3 m minimum still fine
        self.run_custom(c)
        c["wires"][0]["points"] = [[-5, 0, 0.2], [5, 0, 0.2]]
        with self.assertRaises(ValueError):
            self.run_custom(c)


    def test_template_errors(self):
        for req in ({"template": "teapot"}, {"template": 5}, {}, "x", {"template": "dipole", "params": 3},
                    {"template": "dipole", "design_mhz": 0.1}, {"template": "dipole", "params": {"height_m": 1e6}}):
            with self.assertRaises(ValueError, msg=str(req)):
                simulate.template(req)


class Houses(unittest.TestCase):
    REQ = {"antenna": "dipole", "params": {}, "design_mhz": 14.175, "freq_mhz": 14.175,
           "sweep": {"start": 13.3, "stop": 15.05, "points": 9}, "ground": "average"}
    HOUSE = {"x": 0, "y": -6, "w": 9, "d": 6, "h": 5, "roof": 2.5, "rot": 0}

    def run_req(self, houses=None, material="typical", **kw):
        req = dict(self.REQ, **kw)
        if houses is not None:
            req["houses"] = houses
            req["house_material"] = material
        return simulate.run(req)

    def test_resistive_loading_conserves_energy(self):
        """Input power = radiated power + power dissipated in the loading."""
        n = 41
        for rpm in (0.0, 2.0, 10.0):
            pts = np.stack([np.linspace(-5, 5, n + 1), np.zeros(n + 1), np.full(n + 1, 12.0)], 1)
            geom = Geometry([Wire(pts, 0.001, res_per_m=rpm)], (0, n // 2))
            I, zin = solver.solve(geom, F, None)
            p_in = 0.5 * (1.0 / zin).real
            i0, i1 = I[0::2], I[1::2]
            p_diss = 0.5 * np.sum(rpm * geom.L / 3.0 * (np.abs(i0) ** 2 + (i0 * np.conj(i1)).real + np.abs(i1) ** 2))
            eff = solver.radiation_efficiency(geom, I, F, None, zin)
            self.assertAlmostEqual(eff, 1.0 - p_diss / p_in, delta=0.01)
            if rpm == 10.0:
                self.assertLess(eff, 0.9)

    def test_no_houses_changes_nothing(self):
        a = self.run_req()
        b = self.run_req([], "typical")
        c = self.run_req([self.HOUSE], "off")
        for r in (b, c):
            self.assertEqual(a["summary"], r["summary"])
        self.assertIsNone(a["houses"])
        self.assertIsNone(c["houses"])

    def test_nearby_house_changes_the_pattern_and_metal_most(self):
        base = self.run_req()["summary"]
        out = {m: self.run_req([self.HOUSE], m)["summary"] for m in ("light", "typical", "metal")}
        d = {m: abs(s["gain_dbi"] - base["gain_dbi"]) + abs(s["zin"][1] - base["zin"][1]) / 10 for m, s in out.items()}
        self.assertLess(d["light"], d["typical"])
        self.assertLess(d["typical"], d["metal"])
        self.assertGreater(out["metal"]["front_to_back_db"], 3.0)          # the house acts as a reflector
        self.assertAlmostEqual(out["metal"]["bearing_deg"] % 360, 0.0, delta=20)   # pointing away from it (south house)

    def test_house_on_the_other_side_flips_the_pattern(self):
        n = self.run_req([dict(self.HOUSE, y=-6)], "metal")["summary"]["bearing_deg"]
        s = self.run_req([dict(self.HOUSE, y=6)], "metal")["summary"]["bearing_deg"]
        self.assertAlmostEqual(n % 360, 0.0, delta=20)
        self.assertAlmostEqual(s, 180.0, delta=20)

    def test_house_rotation_matches_a_rotated_footprint(self):
        a = self.run_req([dict(self.HOUSE, x=-6, y=0, w=9, d=6, roof=0, rot=0)], "metal")["summary"]
        b = self.run_req([dict(self.HOUSE, x=-6, y=0, w=6, d=9, roof=0, rot=90)], "metal")["summary"]
        self.assertAlmostEqual(a["gain_dbi"], b["gain_dbi"], delta=0.3)
        self.assertAlmostEqual(a["zin"][1], b["zin"][1], delta=2.0)

    def test_mesh_convergence(self):
        from antlab import structures
        res = []
        orig = structures.CELL_FRACTION
        try:
            for frac in (7.0, 10.0, 14.0):
                structures.CELL_FRACTION = frac
                s = self.run_req([self.HOUSE], "metal")["summary"]
                res.append((s["gain_dbi"], s["zin"][0], s["zin"][1]))
        finally:
            structures.CELL_FRACTION = orig
        for r in res[1:]:
            self.assertAlmostEqual(r[0], res[0][0], delta=0.6)
            self.assertAlmostEqual(r[1], res[0][1], delta=0.1 * res[0][1])
            self.assertAlmostEqual(r[2], res[0][2], delta=8.0)

    def test_distant_house_is_ignored_or_negligible(self):
        base = self.run_req()["summary"]
        far = self.run_req([dict(self.HOUSE, x=0, y=-300)], "metal")
        self.assertEqual(far["houses"]["used"], 0)
        self.assertEqual(far["summary"]["gain_dbi"], base["gain_dbi"])
        mid = self.run_req([dict(self.HOUSE, x=0, y=-55)], "metal")["summary"]
        self.assertAlmostEqual(mid["gain_dbi"], base["gain_dbi"], delta=0.4)

    def test_results_are_finite_and_sensible_with_several_houses(self):
        hs = [self.HOUSE, dict(self.HOUSE, x=20, y=15, rot=30), dict(self.HOUSE, x=-18, y=10, w=12, d=8, h=7)]
        r = self.run_req(hs, "typical")
        s = r["summary"]
        self.assertTrue(np.isfinite(s["gain_dbi"]) and -10 < s["gain_dbi"] < 15)
        self.assertTrue(0 < s["efficiency"] <= 1.0)
        self.assertGreaterEqual(r["houses"]["used"], 1)
        self.assertTrue(np.all(np.isfinite(np.array(r["pattern"]["gain_dbi"]))))
        self.assertEqual(len(r["geometry"]["wires"]), 1)       # house wires are not drawn as antenna wires
        self.assertLessEqual(len(r["sweep"]), 9)

    def test_antenna_inside_a_house_is_flagged(self):
        r = self.run_req([dict(self.HOUSE, x=0, y=0, w=20, d=12, h=14, roof=0)], "typical")
        self.assertTrue(any("inside a house" in w for w in r["warnings"]))

    def test_houses_are_left_out_when_the_grid_would_be_too_big(self):
        r = simulate.run(dict(self.REQ, design_mhz=52.0, freq_mhz=52.0, sweep={"start": 50, "stop": 54, "points": 5},
                              houses=[self.HOUSE], house_material="metal"))
        self.assertEqual(r["houses"]["used"], 0)
        self.assertTrue(any("left out" in w for w in r["warnings"]))

    def test_validation(self):
        bad = [
            dict(houses="x"), dict(houses=[7]), dict(houses=[dict(self.HOUSE, w=1e9)]),
            dict(houses=[dict(self.HOUSE, h=float("nan"))]), dict(houses=[dict(self.HOUSE, x=True)]),
        ]
        for extra in bad:
            with self.assertRaises(ValueError):
                simulate.run(dict(self.REQ, house_material="typical", **extra))
        with self.assertRaises(ValueError):
            simulate.run(dict(self.REQ, houses=[self.HOUSE], house_material="granite"))
        many = [dict(self.HOUSE, x=i * 3) for i in range(50)]
        r = simulate.run(dict(self.REQ, houses=many, house_material="typical"))   # extra houses are ignored
        self.assertLessEqual(r["houses"]["requested"], 6)

    def test_custom_antenna_and_tuning_with_a_house(self):
        req = dict(self.REQ, houses=[self.HOUSE], house_material="typical")
        t = simulate.tune(req)
        self.assertEqual(t["key"], "length_pct")
        self.assertAlmostEqual(t["zin"][1], 0.0, delta=3.0)
        c = dict(req, antenna="custom", params={"scale_pct": 100},
                 custom={"wires": [{"points": [[-5, 0, 10], [0, 0, 10], [5, 0, 10]]}], "feed": {"wire": 0, "point": 1}})
        r = simulate.run(c)
        self.assertEqual(len(r["geometry"]["wires"]), 1)


class Api(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = server.make_server("127.0.0.1", 0)
        cls.port = cls.srv.server_address[1]
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def call(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
        h = {"Content-Type": "application/json", **(headers or {})}
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        return r.status, r.headers, raw

    def setUp(self):
        server._hits.clear()

    def test_static_files_and_headers(self):
        for path, ctype in (("/", "text/html"), ("/app.js", "text/javascript"), ("/style.css", "text/css"),
                            ("/favicon.svg", "image/svg+xml")):
            status, h, raw = self.call("GET", path)
            self.assertEqual(status, 200, path)
            self.assertIn(ctype, h["Content-Type"])
            self.assertGreater(len(raw), 100)
            self.assertIn("default-src 'self'", h["Content-Security-Policy"])
            self.assertEqual(h["X-Content-Type-Options"], "nosniff")

    def test_no_path_traversal_or_unknown_files(self):
        for path in ("/../backend/antlab/server.py", "/%2e%2e/backend/antlab/server.py", "/server.py",
                     "/web/app.js", "/etc/passwd", "//etc/passwd"):
            self.assertEqual(self.call("GET", path)[0], 404, path)

    def test_health_and_meta(self):
        self.assertEqual(json.loads(self.call("GET", "/healthz")[2]), {"ok": True})
        meta = json.loads(self.call("GET", "/api/meta")[2])
        self.assertIn("antennas", meta)

    def test_simulate_ok(self):
        body = {"antenna": "dipole", "design_mhz": 14.175, "freq_mhz": 14.175,
                "sweep": {"start": 13.5, "stop": 14.9, "points": 7}, "ground": "average"}
        status, h, raw = self.call("POST", "/api/simulate", body)
        self.assertEqual(status, 200)
        out = json.loads(raw)
        self.assertIn("summary", out)
        self.assertIn("application/json", h["Content-Type"])

    def test_template_and_custom_over_http(self):
        status, _, raw = self.call("POST", "/api/template", {"template": "loop", "design_mhz": 14.175})
        self.assertEqual(status, 200)
        custom = json.loads(raw)
        self.assertEqual(custom["feed"], {"wire": 0, "point": 1})
        body = {"antenna": "custom", "custom": custom, "design_mhz": 14.175, "freq_mhz": 14.175,
                "sweep": {"start": 13.5, "stop": 14.9, "points": 5}, "ground": "average"}
        status, _, raw = self.call("POST", "/api/simulate", body)
        self.assertEqual(status, 200)
        self.assertGreater(json.loads(raw)["geometry"]["segments"], 30)
        status, _, raw = self.call("POST", "/api/simulate", {**body, "custom": {"wires": [], "feed": {}}})
        self.assertEqual(status, 400)
        self.assertEqual(self.call("POST", "/api/template", {"template": "teapot"})[0], 400)
        status, _, raw = self.call("POST", "/api/tune", body)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["key"], "scale_pct")

    def test_tune_ok(self):
        status, _, raw = self.call("POST", "/api/tune", {"antenna": "dipole", "freq_mhz": 14.175})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["key"], "length_pct")

    def test_bad_requests(self):
        self.assertEqual(self.call("POST", "/api/simulate", b"{not json")[0], 400)
        self.assertEqual(self.call("POST", "/api/simulate", b"[1,2]")[0], 400)
        self.assertEqual(self.call("POST", "/api/simulate", b"")[0], 400)
        status, _, raw = self.call("POST", "/api/simulate", {"antenna": "teapot"})
        self.assertEqual(status, 400)
        self.assertIn("Unknown antenna", json.loads(raw)["error"])
        self.assertEqual(self.call("POST", "/api/simulate", b"x" * 70000)[0], 413)
        self.assertEqual(self.call("POST", "/api/other", {})[0], 404)
        self.assertEqual(self.call("GET", "/api/simulate")[0], 404)

    def test_rate_limit(self):
        old = server.RATE_PER_MIN
        server.RATE_PER_MIN = 3
        try:
            codes = [self.call("POST", "/api/simulate", {"antenna": "teapot"})[0] for _ in range(5)]
        finally:
            server.RATE_PER_MIN = old
        self.assertEqual(codes[:3], [400, 400, 400])
        self.assertEqual(codes[3:], [429, 429])

    def test_concurrent_requests(self):
        body = {"antenna": "yagi", "design_mhz": 14.175, "freq_mhz": 14.175,
                "sweep": {"start": 13.5, "stop": 14.9, "points": 5}, "ground": "average"}
        results = []

        def go():
            results.append(self.call("POST", "/api/simulate", body)[0])

        ts = [threading.Thread(target=go) for _ in range(5)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(results, [200] * 5)


if __name__ == "__main__":
    unittest.main()
