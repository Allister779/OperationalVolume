# Operational Volume Calculator

A desktop app for Windows and Linux that works out the **Operational Volume** for an RPAS flight, following Transport Canada **Advisory Circular AC 903-001 Issue 02** (*RPAS Operational Risk Assessment*), section 5.0 and Appendix A.

> Operational Volume = Flight Geography + Contingency Volume + Ground Risk Buffer (at least 1:1)

You import a mission, enter the aircraft and flight details, and the app draws all three volumes on a base map, in a top-down view and a side view. You can then export the Contingency Volume (or another volume) as an ArduPilot geofence or as KML/KMZ.

## Features

- **Import** ArduPilot missions from Mission Planner (`.waypoints` / `.txt`, "QGC WPL 110"), QGroundControl (`.plan`, including survey and corridor patterns), and KML/KMZ routes (lines, polygons, points or Google Earth tracks). You can also drag and drop a file onto the window.
- **Calculate**
  - *Flight Geography*: the route plus the total system error (path definition error, flight technical error, navigation accuracy, latency), added as a linear sum or root-sum-square.
  - *Contingency Volume*: the largest of the contingency procedures you enable (pilot manual takeover, loss of C2, loss of GNSS, power/IMU failure or flight termination, or a fixed operator buffer). It also covers the RTL path. A direct RTL adds the area between the route and home, and the RTL altitude raises the ceiling when it's higher.
  - *Fixed-wing and VTOL turns*: the turn radius comes from the bank angle and airspeed, v² / (g·tan φ), or you can enter it yourself.
    - Loiter waypoints add a circle using the mission's own radius or `WP_LOITER_RAD`, and never smaller than the turn radius.
    - Waypoint turns add an allowance for the aircraft passing the waypoint before it turns: R·sin Δ up to 90°, or R·(1 − cos Δ) beyond 90°, plus wind drift.
    - The RTL loiter circle over home (`RTL_RADIUS`) is added to the Contingency Volume.
  - *Ground risk buffer*: at least 1:1 with height. It uses the AC 5.0(5)(b) rule, so the Flight Geography maximum height is used when the vertical error is more than 10 % of the planned height. You can choose to vary it with each segment's height, as AC 5.0(5)(a) allows.
  - *Adjacent area* (optional): the distance reachable in TERP (180 s by default, per AC 2.3(1)(q)) at maximum speed plus wind.
  - *Intrinsic GRC* from Table 1, using the operating weight and the population density you enter. It includes the VLOS −1 credit.
- **Terrain (DEM)**: you can get ground elevations in two ways:
  - Pull them from the Natural Resources Canada **CDEM** elevation service. This happens automatically on import, and you can turn that off.
  - Open your own **GeoTIFF DEM**, for example CDEM or HRDEM tiles from open.canada.ca, or a provincial DEM. This works offline. Supported coordinate systems are WGS84/NAD83 geographic, Web Mercator, UTM (NAD83, NAD83(CSRS), WGS84), Canada Atlas Lambert and Alberta 10TM.
  - The **Waypoints vs terrain** tab compares every waypoint with the ground under it: height in the file, height above takeoff, ground elevation, height above ground and altitude above sea level. It flags waypoints that are below ground, have less than 15 m clearance, or are above 400 ft AGL.
  - The side view draws the terrain, and the app warns about low clearance anywhere along the route.
- **Views**
  - A top-down view on the NRCan Canada Base Map, OpenStreetMap or satellite imagery.
  - A side view along the route, showing terrain, the Flight Geography band and the ceilings.
  - A cross-section in the style of AC Figure 2.
- **Export**
  - An ArduPilot geofence for Mission Planner (`.waypoints` with fence items 5001/5002/5000).
  - A QGroundControl `.plan` with a `geoFence` section. A QGC mission is kept unchanged, and a Mission Planner mission is converted.
  - KML or KMZ, with the volumes extruded to their ceilings.
  - GeoJSON.
  - Suggested fence parameters (`FENCE_TYPE`, `FENCE_ALT_MAX`, and so on).
  - A PDF report with the map, the side view, all inputs and how each value was worked out.
  - Fence polygons are cut down to ArduPilot's 70-vertex limit, then pushed outward so the fence never cuts inside the volume.
- **Units**: choose the unit for each kind of value in the Units dialog: speeds (m/s, km/h, kt, mph), heights (m, ft), distances, rates (m/s, ft/min, ft/s), times and weight. You can also change the unit of any single input with the unit menu beside it. Presets: Metric (m, m/s; the default), Metric (km/h) and Aviation (ft, kt, NM).
- **Theme**: follows the system light/dark setting, or you can choose light or dark.
- **Projects**: save and reopen all inputs, the mission and the terrain as an `.ovproj` file.

## Running it

| Platform | File | How |
|---|---|---|
| Windows 10/11 (x64) | `OperationalVolumeCalculator-1.2.0-win-x64.zip` | Unzip anywhere and run `Operational Volume Calculator.exe`. The build isn't code-signed, so Windows SmartScreen may ask you to confirm ("More info" › "Run anyway"). |
| Ubuntu / Debian | `operational-volume-calculator_1.2.0_amd64.deb` | `sudo apt install ./operational-volume-calculator_1.2.0_amd64.deb` |

The base maps and the NRCan terrain service need an internet connection. Everything else works offline.

## How the numbers are calculated

All values are worked out in SI units. `v` is the maximum airspeed, `w` is the worst-case wind, `vg = v + w`, and `h` is the Flight Geography ceiling (the worst-case height for descents).

| Item | Formula | Reference |
|---|---|---|
| Horizontal TSE | path definition + FTE + navigation + latency × vg (+ margin), or RSS | 5.0(3) |
| Vertical TSE | path definition + FTE + altimetry + latency × climb rate | 5.0(3) |
| Flight Geography | route buffered by horizontal TSE; ceiling = planned max AGL + vertical TSE | 2.3(1)(k) |
| Manual takeover | (recognise + take-over time) × vg + manoeuvre | 5.0(4)(d) |
| Loss of C2 | failsafe timeout × vg + manoeuvre (the RTL path itself is added geometrically) | 5.0(4)(b) |
| Loss of GNSS | (hold time + h / descent rate) × (w + IMU drift) | 5.0(4)(c), App. A(2)(b)(ii) |
| Failure, ballistic | √(2h/g) × vg (no drag, so conservative) | App. A(2)(b)(iii) |
| Failure, parachute/spin | forward carry + (h / descent rate) × w | App. A(2)(b)(iii) |
| Manoeuvre, multirotor | v² / 2a + w × v / a | |
| Manoeuvre, fixed-wing/VTOL | turn radius R = v² / (g tan φ) (or entered) + wind drift during the half-turn | |
| Waypoint turn allowance | R·sin Δ (Δ ≤ 90°) or R·(1 − cos Δ) (Δ > 90°) + w·Δ·R / v, around the waypoint | |
| Loiter / RTL loiter | circle of max(loiter radius, R) | |
| Contingency buffer | largest enabled scenario | 2.3(1)(g) |
| CV ceiling | max(FG ceiling + vertical buffer, RTL altitude + vertical TSE) | 5.0(4)(b) |
| Ground risk buffer | ratio (≥ 1) × height (planned max AGL, or FG max if vertical TSE > 10 %) | 2.3(1)(o), 5.0(5) |
| Adjacent area | TERP × vg | 2.3(1)(a), 9.1 |

The unit tests check the AC Appendix A worked example. Loss of GNSS with a 2-minute hold, a 500 ft/min descent from 300 ft, a 25 kt wind and a 2 kt IMU drift gives **1.17 NM**, the same as the AC.

### Heights

Mission Planner and QGC heights that are *relative to home* are treated as above ground level, unless terrain has been loaded. AMSL heights are converted using the mission's home elevation or the takeoff elevation you enter. Terrain-frame heights (`MAV_FRAME_GLOBAL_TERRAIN_ALT`) are used as AGL directly. ArduPilot's `FENCE_ALT_MAX` is measured above home, so the exported fence parameter uses the Contingency Volume ceiling *above takeoff*.

## Notes and limits

- This is a planning aid. It doesn't replace the operator's own RPAS ORA or any Transport Canada approval. Check airspace with NAV CANADA, NOTAMs and the Canada Flight Supplement.
- ArduPilot needs a MAVLink 2 link to upload polygon fences, and each polygon is limited to 70 vertices.
- When a volume splits into separate parts (for example, two KML routes far apart), each part is exported as its own inclusion polygon. Check how your firmware version treats multiple inclusion fences.
- Holes in a volume (for example, a loop route around a lake) are exported as exclusion polygons.
- CDEM elevations cover Canada only.

## Building from source

Requires Node.js 22.

```bash
npm install
npm test            # calculation, import and export tests
npm start           # run the app in development
npm run dist:linux  # .deb in dist/
npm run dist:win    # Windows zip in dist/
```

The `.github/workflows/build.yml` workflow builds a proper Windows installer (NSIS `.exe`) and the Linux .deb package on GitHub's own runners. To use it, push the project to a GitHub repository and run the workflow.

### Project layout

```
main.mjs, preload.cjs   Electron main process (dialogs, theme, NRCan terrain, PDF)
src/lib/parsers.js      Mission Planner / QGC / KML / KMZ import
src/lib/calc.js         AC 903-001 calculations and geometry
src/lib/exporters.js    Geofence, KML/KMZ, GeoJSON export
src/ui/                 Input form and side view
src/app.js              Map, results panel and app wiring
samples/                Canadian example missions (Carp ON, Saskatoon SK, Cold Lake AB)
test/                   Node test suite
```
