# Antenna Bench

A web app that models wire antennas over real ground: radiation pattern in 3-D, gain, take-off angle,
feed impedance, SWR across the band, front-to-back, and a build sheet with element lengths.
Dipole, inverted V, vertical and Yagi (2 to 6 elements), HF through VHF (1 to 500 MHz).

**The garden:** put up to 6 antennas and 20 houses and trees in one 3-D scene. Each antenna has its own band,
type, settings and position and is solved separately; its radiation pattern and its ground footprint are drawn
in the scene. Click an item in the list or in the scene to edit it, drag it across the ground to move it,
drag empty space to rotate the view. "Save garden" writes a `.antenna.json` file, "Open garden" loads one, and
the garden is also remembered in the browser automatically. Houses and trees are for planning the layout only:
the solver does not model how they change the signal.

Python standard library plus NumPy on the server. No database, no build step, no front-end dependencies.

## Run it on your own PC (Windows, no server)

**Quickest:** install Python 3.10+ from python.org (tick "Add python.exe to PATH"), then double-click `run.bat`.
It installs NumPy once, starts the app and opens your browser.

**Make a standalone .exe:** double-click `build_exe.bat`. It installs PyInstaller and produces
`dist\AntennaBench.exe`, a single file you can copy to any Windows PC without Python. Double-click it and the app
opens in your browser; close the console window to stop it. Windows SmartScreen may warn about an unsigned
program the first time (More info, then Run anyway). If antivirus flags the single file, change `--onefile` to
`--onedir` in `build_exe.bat` and run the exe inside `dist\AntennaBench\`.

On Mac or Linux: `python3 launcher.py`.

## Run it from the command line

    pip install -r requirements.txt
    PYTHONPATH=backend python3 -m antlab.server        # http://localhost:8000

## Tests

    ./run_tests.sh

The suite checks the solver against known physics (half-wave dipole 2.15 dBi, quarter-wave monopole 5.16 dBi,
monopole = half a dipole over perfect ground, radiated power = input power over perfect ground, quadrature and
segmentation convergence), the API (validation, rate limiting, path traversal, concurrency) and the front-end maths
and drawing code.

## Deploy on a subdomain

1. DNS: add an A record (and AAAA if you use IPv6) for `antenna.yourdomain.com` pointing at the server.
2. On the server, with Docker installed:

       cp .env.example .env        # set DOMAIN=antenna.yourdomain.com
       docker compose up -d --build

   Caddy fetches and renews the HTTPS certificate by itself. Ports 80 and 443 must be open.

If you already run Caddy or Nginx on the server, publish the app on localhost only
(`docker run -p 127.0.0.1:8000:8000 ...`) and proxy to it:

    # Caddy
    antenna.yourdomain.com { reverse_proxy 127.0.0.1:8000 }

    # Nginx (inside your TLS server block)
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header X-Forwarded-For $remote_addr;
    }

Keep `TRUST_PROXY=1` only when the app is reachable through the proxy alone, otherwise clients can fake their IP
and dodge the rate limit.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | 8000 / 0.0.0.0 | Where the server listens |
| `RATE_PER_MIN` | 180 | API requests per minute per client IP |
| `MAX_CONCURRENT` | 2 | Simulations running at once; others queue up to 20 s, then get a 503 |
| `TRUST_PROXY` | off | Read the client IP from `X-Forwarded-For` |

A typical request takes 0.1 to 1.5 s. Size limits (240 segments, sweep cost cap) keep any single request bounded.

## Houses and the radiation pattern

Houses in the garden are part of the calculation. Each one is turned into a wire-grid box (walls, and a flat or
gabled roof) a little above the ground, and solved together with the antenna, so it changes that antenna's pattern,
gain, take-off angle, impedance and SWR. Move or resize a house, or move an antenna, and the results update.

- **Houses in the calculation** (Garden panel) picks how the walls behave: *metal-clad* (strongest effect, a worst
  case), *typical house*, *wood or brick* (weak), or *ignore houses*. The grid wires carry resistance so the walls
  absorb as well as reflect. These three are rough planning presets, not measured building properties.
- The grid cell is about a tenth of a wavelength, loosened toward a sixth when needed. Houses beyond about three
  wavelengths are left out, and so are the farthest ones if the model would get too big. Above roughly 30 MHz a
  house needs too many segments for the online solver and is left out; the app says so in the warnings.
- With houses present the SWR sweep uses at most 9 points and a lighter integration, so a solve takes a second or two.
- Not modelled: trees, roofing details, house contents, and coupling between antennas (each antenna is solved alone).
- Checked in the tests: energy balance of the lossy wires, convergence as the grid is refined, reflector direction,
  rotation and position conventions, and that distant houses do nothing.

## Naming and several antennas

Every antenna has a **Name** field, and **Duplicate antenna** makes a copy under a new name. Saved designs in
*My antennas* can be added to the garden as many times as you like; copies are numbered automatically.

## How accurate is it?

The solver is a thin-wire method-of-moments code written for this project (Galerkin, triangle basis, reduced
kernel). Free-space and perfect-ground results match theory closely (see the tests). Real ground uses an image
with Fresnel reflection coefficients, which is a good approximation for antennas above about 0.1 wavelength but is
not a Sommerfeld solution like NEC. The vertical is modelled as having a good radial system; ground-system loss
is not included. Use it for design and comparison, and verify a build with an analyser.

## Layout

    launcher.py                  starts the app locally and opens the browser (also the .exe entry point)
    backend/antlab/solver.py     method-of-moments solver, far field, ground model
    backend/antlab/antennas.py   antenna generators and their parameter specs (the UI is built from these)
    backend/antlab/simulate.py   request validation, SWR sweep, pattern, summary, tune-to-resonance
    backend/antlab/server.py     HTTP server, rate limit, static files
    web/                         index.html, style.css, app.js (canvas drawing, no libraries)
    tests/                       Python and Node tests

## Designing your own antenna

Click **Design your own antenna** at the top of the Garden panel. A designer window opens with a 3-D preview of your wires and a live result (SWR, gain, feed impedance) as you work.

- **Draw:** drag a point in the preview to move it (tick "Drag points up and down" to change its height), drag empty space to rotate, scroll to zoom. Points that are joined stay joined when you move them. You can also type exact coordinates in the table (metres: x east, y north, z up; z = 0 is the ground).
- **Build:** add wires and points, choose the feed point, or start from a template (dipole, inverted V, vertical, Yagi, square loop, inverted L).
- **Tune to resonance** resizes the whole shape so the feed has no reactance.
- **Add to garden** places it on the map. **Save to my antennas** keeps it in the "My antennas" list (stored in your browser) so you can add it again later or edit it. An antenna already on the map can be reopened with "Open in the designer".
- Your unsaved work is remembered if you close the window.

Rules: wires connect only where they share a point at exactly the same position. The feed must be where exactly two wire segments meet, or the end of a wire standing on the ground. Wires must be at least 0.3 m (or five wire radii) above ground unless they touch it, and none may run along the ground. Limits: 12 wires, 40 points per wire, 80 points in total, coordinates within 100 m, 24 saved antennas.

## Adding an antenna

Add an entry to `ANTENNAS` and a branch in `build()` in `antennas.py`. The controls appear in the UI automatically.
To use NEC instead of the built-in solver, replace `solver.solve` and `solver.radiation_intensity` with a
nec2c-backed version that returns the same values; nothing else changes.

## Designer: height and wire table (MMANA-GAL style)

* **Height** – every preset has a height box, and the designer has "Height of lowest point" which lifts or lowers the whole antenna. The ground and houses react to it as usual.
* **Wire table** – each wire is a straight line X1 Y1 Z1 to X2 Y2 Z2 (metres; x east, y north, z up) with an optional radius (mm) and segment count. Blank means "use the wire diameter" / "choose automatically". Wires join where an end sits exactly on another end.
* **Source** – pick a wire and a position in percent along it (50 = centre).
* **Views** – 3D, Top, Front and Side. Drag a point in any view; every wire end at that spot moves with it.
* **Results** – SWR across the band plus azimuth and elevation patterns update as you edit.
* Limits: 40 wires, 100 segments per wire, 160 segments overall in the table (older designs with multi-point wires are split into straight wires automatically).
