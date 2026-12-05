# SPDX-License-Identifier: AGPL-3.0-or-later
"""Independent Python implementations of the brew-math formulas, used to generate golden
test cases. Written separately from the TypeScript so coding mistakes in either show up.
Published reference values are added by hand and labeled with their source."""
import json, math, os

OUT = os.path.dirname(os.path.abspath(__file__))
os.makedirs(OUT, exist_ok=True)
PY = "independent Python implementation of the published formula (test/golden/generate.py)"

GAL = 3.785411784
LB = 0.45359237
def f2c(f): return (f - 32) / 1.8
def c2f(c): return c * 1.8 + 32
def plato(sg): return -616.868 + 1111.14 * sg - 630.272 * sg**2 + 135.997 * sg**3
def sg_from_plato(p): return 1 + p / (258.6 - (p / 258.2) * 227.1)

def write(name, data):
    with open(f"{OUT}/{name}.json", "w") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")

def case(args, expected, tol, source=PY):
    return {"args": args, "expected": expected, "tolerance": tol, "source": source}

# ---------------------------------------------------------------- units
# The quick-reference table lists SG to 3 decimals; ±0.0005 SG is about ±0.13 °P.
PLATO_TABLE_TOL = 0.15
units = {
    "massToKg": [
        case(args, expected, 1e-09,
             "NIST SP 811 Appendix B mass conversion factors")
        for args, expected in (
            ([250000, 'mg'], 0.25),
            ([500, 'g'], 0.5),
            ([2, 'kg'], 2),
            ([1, 'lb'], 0.45359237),
            ([1, 'oz'], 0.028349523125),
        )
    ],
    "volumeToLiters": [
        case(args, expected, 1e-09,
             "NIST SP 811 Appendix B customary and imperial volume factors; US beer barrel 31 US gallons, UK brewery barrel 36 imperial gallons")
        for args, expected in (
            ([1000, 'ml'], 1),
            ([2, 'l'], 2),
            ([1, 'tsp'], 0.00492892159375),
            ([1, 'tbsp'], 0.01478676478125),
            ([1, 'floz'], 0.0295735295625),
            ([1, 'cup'], 0.2365882365),
            ([1, 'pt'], 0.473176473),
            ([1, 'qt'], 0.946352946),
            ([1, 'gal'], 3.785411784),
            ([1, 'bbl'], 117.347765304),
            ([1, 'ifloz'], 0.0284130625),
            ([1, 'ipt'], 0.56826125),
            ([1, 'iqt'], 1.1365225),
            ([1, 'igal'], 4.54609),
            ([1, 'ibbl'], 163.65924),
        )
    ],
    "timeToMinutes": [
        case(args, expected, 1e-09,
             "Definitions of minutes, hours, days, and weeks")
        for args, expected in (
            ([60, 'sec'], 1),
            ([2, 'min'], 2),
            ([1, 'hr'], 60),
            ([1, 'day'], 1440),
            ([1, 'week'], 10080),
        )
    ],
    "minutesToDays": [
        case(args, expected, 1e-09,
             "1 day is 1,440 minutes")
        for args, expected in (
            ([0], 0),
            ([720], 0.5),
            ([1440], 1),
            ([2880], 2),
            ([10080], 7),
        )
    ],
    "milliSgToSg": [case([n], sg, 1e-12, "definition: scaled SG is 1,000 times SG")
                     for n, sg in ((998, 0.998), (1000, 1), (1052.5, 1.0525))],
    "ppgToPotentialSg": [
        case([0], 1, 1e-12, "SG scale: water at zero gravity points"),
        case([10], 1.01, 1e-12, "SG scale: ten gravity points"),
        case([35], 1.035, 1e-12, "SG scale: 35 gravity points, typical honey potential"),
        case([37.5], 1.0375, 1e-12, "SG scale: 37.5 gravity points"),
        case([46], 1.046, 1e-12, "SG scale: 46 gravity points, typical sucrose potential"),
    ],
    "sgToPlato": [case([1.040], 10.0, PLATO_TABLE_TOL, "Plato table: 1.040 = 10.0 °P (beerandbrewing.com SG-Plato reference)"),
                  case([1.048], 12.0, PLATO_TABLE_TOL, "Plato table: 1.048 = 12.0 °P (beerandbrewing.com SG-Plato reference)"),
                  case([1.056], 13.8, PLATO_TABLE_TOL, "Plato table: 1.056 = 13.8 °P (beerandbrewing.com SG-Plato reference)"),
                  case([1.064], 15.7, PLATO_TABLE_TOL, "Plato table: 1.064 = 15.7 °P (beerandbrewing.com SG-Plato reference)"),
                  case([1.080], 19.3, PLATO_TABLE_TOL, "Plato table: 1.080 = 19.3 °P (beerandbrewing.com SG-Plato reference)"),
                  case([1.000], plato(1.000), 1e-9)],
    "platoToSg": [case([2], 1.0078, 0.00006, "Plato to SG table, calculator.academy: 2 °P = 1.0078"),
                  case([5], 1.0197, 0.00006, "Plato to SG table, calculator.academy: 5 °P = 1.0197"),
                  case([8], 1.0318, 0.00006, "Plato to SG table, calculator.academy: 8 °P = 1.0318"),
                  case([9], 1.0359, 0.00006, "Plato to SG table, calculator.academy: 9 °P = 1.0359"),
                  case([10], 1.0400, 0.00006, "Plato to SG table, calculator.academy: 10 °P = 1.0400"),
                  case([0], 1.0, 1e-12)],
    "cToF": [case([0], 32, 1e-9, "definition"), case([100], 212, 1e-9, "definition"), case([-40], -40, 1e-9, "definition"),
             case([20], 68, 1e-9, "definition"), case([66.7], 152.06, 1e-9, "definition")],
    "fToC": [case([32], 0, 1e-9, "definition"), case([212], 100, 1e-9, "definition"), case([-40], -40, 1e-9, "definition"),
             case([68], 20, 1e-9, "definition"), case([152], f2c(152), 1e-9, "definition")],
    "gallonsToLiters": [case([1], 3.785411784, 1e-12, "US gallon definition"), case([5], 18.92705892, 1e-9, "US gallon definition"),
                        case([0.5], 1.892705892, 1e-9, "US gallon definition"), case([10], 37.85411784, 1e-9, "US gallon definition"),
                        case([0], 0, 0, "definition")],
    "lbToKg": [case([1], 0.45359237, 1e-12, "international pound definition"), case([10], 4.5359237, 1e-9, "definition"),
               case([2.2], 0.997903214, 1e-9, "definition"), case([0.5], 0.226796185, 1e-9, "definition"), case([0], 0, 0, "definition")],
    "ozToG": [case([1], 28.349523125, 1e-9, "avoirdupois ounce definition"), case([2], 56.69904625, 1e-9, "definition"),
              case([0.5], 14.1747615625, 1e-9, "definition"), case([16], 453.59237, 1e-9, "16 oz = 1 lb"), case([0], 0, 0, "definition")],
    "quartsToLiters": [case([1], 0.946352946, 1e-12, "US quart definition"), case([4], 3.785411784, 1e-9, "4 qt = 1 gal"),
                       case([2], 1.892705892, 1e-9, "definition"), case([0.5], 0.473176473, 1e-9, "definition"), case([0], 0, 0, "definition")],
    "psiToKpa": [case([1], 6.894757293, 1e-6, "definition"), case([12], 82.73708752, 1e-6, "definition"),
                 case([14.5038], 100.0, 0.001, "1 bar = 14.5038 psi"), case([30], 206.8427188, 1e-6, "definition"), case([0], 0, 0, "definition")],
    "srmToEbc": [case([1], 1.97, 1e-9, "EBC = SRM × 1.97"), case([10], 19.7, 1e-9, "EBC = SRM × 1.97"), case([40], 78.8, 1e-9, "EBC = SRM × 1.97"),
                 case([4], 7.88, 1e-9, "EBC = SRM × 1.97"), case([0], 0, 0, "EBC = SRM × 1.97")],
    "lovibondToSrm": [case([L], 1.3546 * L - 0.76, 1e-9, "SRM = 1.3546 × °L − 0.76") for L in (2, 10, 40, 120, 500)],
}
write("units", units)

# ---------------------------------------------------------------- gravity
def abv_std(og, fg): return (og - fg) * 131.25
def abv_alt(og, fg): return (76.08 * (og - fg) / (1.775 - og)) * (fg / 0.794)
def app_att(og, fg): return (og - fg) / (og - 1) * 100
def real_att(og, fg):
    oe, ae = plato(og), plato(fg); re = 0.1808 * oe + 0.8192 * ae
    return (oe - re) / oe * 100
def cals(og, fg):
    a = 1881.22 * fg * (og - fg) / (1.775 - og)
    c = 3550.0 * fg * ((0.1808 * og) + (0.8192 * fg) - 1.0004)
    return a + max(c, 0)
pairs = [(1.050, 1.010), (1.040, 1.008), (1.065, 1.012), (1.090, 1.020), (1.120, 1.000), (1.035, 1.035)]
gravity = {
    "abvStandard": [case([1.050, 1.010], 5.25, 1e-9, "worked example: (1.050 − 1.010) × 131.25")] + [case([o, f], abv_std(o, f), 1e-9) for o, f in pairs],
    "abvAlternate": [case([o, f], abv_alt(o, f), 1e-9) for o, f in pairs],
    "apparentAttenuation": [case([1.050, 1.010], 80.0, 1e-9, "worked example: 40 of 50 points")] + [case([o, f], app_att(o, f), 1e-9) for o, f in pairs],
    "realAttenuation": [case([o, f], real_att(o, f), 1e-9) for o, f in pairs],
    "caloriesPer355ml": [case([o, f], cals(o, f), 1e-6) for o, f in pairs],
}
write("gravity", gravity)

# ---------------------------------------------------------------- hydrometer
def dens(t): return 1.00130346 - 0.000134722124 * t + 0.00000204052596 * t**2 - 0.00000000232820948 * t**3
def hyd(sg, tc, cc=15.56): return sg * dens(c2f(tc)) / dens(c2f(cc))
hydro = {"correctHydrometer": [case([1.050, 15.56], 1.050, 1e-9, "no correction at the calibration temperature")] +
         [case([sg, t], hyd(sg, t), 1e-9) for sg, t in ((1.050, 26.7), (1.060, 37.8), (1.010, 4.4), (1.080, 50), (1.040, 20))] +
         [case([1.050, 20, 20], 1.050, 1e-9, "no correction when sample equals calibration temperature")]}
write("hydrometer", hydro)

# ---------------------------------------------------------------- refractometer
def terrill(ob, fb, w=1.04):
    ob, fb = ob / w, fb / w
    return 1 - 0.0044993 * ob + 0.011774 * fb + 0.00027581 * ob**2 - 0.0012717 * fb**2 - 0.0000072800 * ob**3 + 0.000063293 * fb**3
refr = {
    "refractometerSg": [case([b], sg_from_plato(b / 1.04), 1e-12) for b in (5, 10, 12.5, 15, 20, 25)] + [case([12, 1.0], sg_from_plato(12), 1e-12)],
    "refractometerFinalGravity": [case([o, f], terrill(o, f), 1e-12) for o, f in ((12, 6, ), (15, 7.5), (20, 9), (10, 5), (25, 12))] +
                                 [case([12, 12], terrill(12, 12), 1e-12), case([18, 8, 1.0], terrill(18, 8, 1.0), 1e-12)],
}
write("refractometer", refr)

# ---------------------------------------------------------------- mash water
def strike(r, t1, t2): return 0.41 / r * (t2 - t1) + t2
QT_PER_LB_TO_L_PER_KG = 0.946352946 / LB
palmer = strike(1.5 * QT_PER_LB_TO_L_PER_KG, f2c(70), f2c(156))
def infuse(t1, t2, g, wm, tw=100): return (t2 - t1) * (0.41 * g + wm) / (tw - t2)
mash = {
    "strikeTemperature": [case([1.5 * QT_PER_LB_TO_L_PER_KG, f2c(70), f2c(156)], f2c(167.5), 0.3,
                               "Palmer, How to Brew: 1.5 qt/lb, grain 70 °F, target 156 °F → strike 167.5 °F (metric constant 0.41 differs by <0.3 °C)")] +
                         [case([r, t1, t2], strike(r, t1, t2), 1e-9) for r, t1, t2 in ((3, 20, 67), (2.5, 18, 65), (4, 22, 68), (2.6, 10, 66), (3.5, 25, 72))],
    "infusionVolume": [case([{"currentTempC": a, "targetTempC": b, "grainKg": g, "waterInMashL": w}], infuse(a, b, g, w), 1e-9)
                       for a, b, g, w in ((40, 52, 5, 15), (52, 63, 5, 15), (63, 72, 4.5, 13.5), (50, 66, 10, 30), (45, 55, 2, 6))] +
                      [case([{"currentTempC": 63, "targetTempC": 72, "grainKg": 5, "waterInMashL": 15, "infusionTempC": 95}], infuse(63, 72, 5, 15, 95), 1e-9)],
}
ABSORB = 0.125 * GAL / LB  # Palmer: grain keeps 0.125 gal of water per lb
def sparge(pre, mash_l, kg, a=ABSORB, dead=0): return max(pre - (mash_l - kg * a - dead), 0)
mash["spargeVolume"] = (
    [case([{"preBoilVolumeL": 6.5 * GAL, "mashWaterL": 3.75 * GAL, "grainKg": 10 * LB}], 4 * GAL, 1e-9,
          "worked example with Palmer's 0.125 gal/lb absorption: 10 lb grain, 3.75 gal mash, 6.5 gal pre-boil → 6.5 − (3.75 − 1.25) = 4 gal")] +
    [case([{"preBoilVolumeL": p, "mashWaterL": m, "grainKg": g, "grainAbsorptionLPerKg": a, "mashTunDeadspaceL": d}], sparge(p, m, g, a, d), 1e-9)
     for p, m, g, a, d in ((28, 15, 5, 1.0, 1.0), (32, 18, 6, 0.8, 2.0), (60, 35, 12, 1.04, 3.0), (12, 7, 2.5, 1.1, 0.5))] +
    [case([{"preBoilVolumeL": 26, "mashWaterL": 32, "grainKg": 5}], 0, 0,
          "full-volume (BIAB) mash: the mash water already covers the pre-boil volume, so no sparge")]
)
write("mash-water", mash)

# ---------------------------------------------------------------- dilution
def adj(v, a, b):
    v2 = v * (a - 1) / (b - 1); return {"finalVolumeL": v2, "changeL": v2 - v}
dil = {"gravityAdjustment": [case([20, 1.060, 1.050], {"finalVolumeL": 24.0, "changeL": 4.0}, 1e-9, "worked example: 20 L × 60 points = 24 L × 50 points")] +
       [case([v, a, b], adj(v, a, b), 1e-9) for v, a, b in ((25, 1.040, 1.048), (19, 1.070, 1.060), (10, 1.100, 1.080), (30, 1.045, 1.045), (5, 1.030, 1.050))]}
write("dilution", dil)

# ---------------------------------------------------------------- carbonation
def resid(tc): t = c2f(tc); return 3.0378 - 0.050062 * t + 0.00026555 * t**2
def prime(v, tc, vol, f=1.0): return 15.195 * (v / GAL) * (vol - resid(tc)) * f
def keg(tc, v):
    t = c2f(tc)
    psi = -16.6999 - 0.0101059 * t + 0.00116512 * t**2 + 0.173354 * t * v + 4.24267 * v - 0.0684226 * v**2
    return psi * 6.894757293168361
carb = {
    "residualCo2": [case([t], resid(t), 1e-9) for t in (2, 10, 18, 20, 24)],
    "primingSugar": [case([{"volumeL": v, "beerTempC": t, "targetVolumes": vol, "sugar": s}], prime(v, t, vol, 1.0 if s == "corn-sugar" else 0.91), 1e-9)
                     for v, t, vol, s in ((19, 20, 2.4, "corn-sugar"), (19, 20, 2.4, "table-sugar"), (23, 18, 2.6, "corn-sugar"), (10, 22, 3.0, "corn-sugar"), (40, 15, 2.2, "table-sugar"))],
    "kegPressure": [case([t, v], keg(t, v), 1e-9) for t, v in ((3.3, 2.5), (1, 2.4), (4, 2.7), (7, 2.2), (2, 3.0))],
}
write("carbonation", carb)

# ---------------------------------------------------------------- yeast
def cells(v, og, r): return r * v * 1000 * plato(og) / 1000
def starter(c0, v, sg=1.036):
    ext = v * 1000 * sg * plato(sg) / 100; ir = c0 / ext
    g = 1.4 if ir < 1.4 else (2.33 - 0.67 * ir if ir < 3.5 else 0.0)
    return {"extractG": ext, "newCellsBillion": g * ext, "totalCellsBillion": c0 + g * ext}
yeast = {
    "cellsNeeded": [case([v, og, r], cells(v, og, r), 1e-9) for v, og, r in ((20, 1.050, 0.75), (20, 1.050, 1.5), (23, 1.065, 0.75), (19, 1.040, 0.75), (40, 1.080, 1.0))],
    "packsNeeded": [case([c, p], n, 0, "ceiling of cells needed / cells per pack") for c, p, n in ((180, 100, 2), (200, 100, 2), (201, 100, 3), (90, 100, 1), (450, 90, 5))],
    "starterCells": [case([{"initialCellsBillion": c, "starterVolumeL": v}], starter(c, v), 1e-9) for c, v in ((100, 1), (100, 2), (200, 1), (300, 1), (50, 2))] +
                    [case([{"initialCellsBillion": 150, "starterVolumeL": 1.5, "starterSg": 1.040}], starter(150, 1.5, 1.040), 1e-9)],
}
write("yeast", yeast)

# ---------------------------------------------------------------- IBU
TINSETH_TABLE = {  # Glenn Tinseth, realbeer.com/hops/research.html, decimal utilization
    (1.030, 30): 0.212, (1.050, 60): 0.231, (1.050, 30): 0.177, (1.050, 15): 0.114, (1.070, 60): 0.193,
    (1.080, 90): 0.188, (1.040, 45): 0.232, (1.100, 120): 0.161, (1.060, 9): 0.070, (1.120, 70): 0.127,
}
def tins_u(g, t): return 1.65 * 0.000125**(g - 1) * (1 - math.exp(-0.04 * t)) / 4.15
def tins(a, w, t, v, g): return tins_u(g, t) * (a / 100 * w * 1000 / v)
def rag_u(t): return (18.11 + 13.86 * math.tanh((t - 31.32) / 18.27)) / 100
def rag(a, w, t, v, g):
    ga = (g - 1.050) / 0.2 if g > 1.050 else 0
    return rag_u(t) * (a / 100 * w * 1000 / v) / (1 + ga)
hops = [(12, 28, 60, 20, 1.050), (5.5, 30, 15, 20, 1.045), (14, 20, 90, 23, 1.080), (6, 50, 5, 19, 1.060), (4, 40, 0, 20, 1.050)]
ibu = {
    "tinsethUtilization": [case([g, t], u, 0.0006, "Tinseth utilization table (realbeer.com/hops/research.html)") for (g, t), u in TINSETH_TABLE.items()],
    "tinsethIbu": [case([{"alphaAcidPct": a, "hopGrams": w, "minutes": t}, {"volumeL": v, "boilSg": g}], tins(a, w, t, v, g), 1e-9) for a, w, t, v, g in hops],
    "ragerUtilization": [case([t], rag_u(t), 1e-12) for t in (0, 15, 30, 60, 90)],
    "ragerIbu": [case([{"alphaAcidPct": a, "hopGrams": w, "minutes": t}, {"volumeL": v, "boilSg": g}], rag(a, w, t, v, g), 1e-9) for a, w, t, v, g in hops],
    "totalIbu": [case([[{"alphaAcidPct": a, "hopGrams": w, "minutes": t} for a, w, t, _, _ in hops[:3]], {"volumeL": 20, "boilSg": 1.050}],
                      sum(tins(a, w, t, 20, 1.050) for a, w, t, _, _ in hops[:3]), 1e-9),
                 case([[{"alphaAcidPct": a, "hopGrams": w, "minutes": t} for a, w, t, _, _ in hops[:3]], {"volumeL": 20, "boilSg": 1.060}, "rager"],
                      sum(rag(a, w, t, 20, 1.060) for a, w, t, _, _ in hops[:3]), 1e-9),
                 case([[], {"volumeL": 20, "boilSg": 1.050}], 0, 0, "no hops, no IBUs"),
                 case([[{"alphaAcidPct": 12, "hopGrams": 28, "minutes": 60}], {"volumeL": 20, "boilSg": 1.050}], tins(12, 28, 60, 20, 1.050), 1e-9),
                 case([[{"alphaAcidPct": a, "hopGrams": w, "minutes": t} for a, w, t, _, _ in hops], {"volumeL": 40, "boilSg": 1.070}, "rager"],
                      sum(rag(a, w, t, 40, 1.070) for a, w, t, _, _ in hops), 1e-9)],
}
write("ibu", ibu)

# ---------------------------------------------------------------- color
def mcu(grains, v): return sum(kg / LB * l for kg, l in grains) / (v / GAL)
def morey(grains, v): return 1.4922 * mcu(grains, v)**0.6859
bills = [([(4.5, 2)], 20), ([(4.5, 2), (0.3, 60)], 20), ([(5, 3), (0.5, 40), (0.2, 350)], 23), ([(3.6, 1.8)], 19), ([(6, 4), (0.4, 120), (0.3, 500)], 25)]
color = {
    "mcu": [case([[{"kg": k, "lovibond": l} for k, l in g], v], mcu(g, v), 1e-9) for g, v in bills] +
           [case([[{"kg": LB * 10, "lovibond": 10}], GAL * 10], 10.0, 1e-9, "worked example: 10 lb of 10 °L in 10 gal = 10 MCU")],
    "moreySrm": [case([[{"kg": k, "lovibond": l} for k, l in g], v], morey(g, v), 1e-9) for g, v in bills],
}
write("color", color)

# ---------------------------------------------------------------- mead / wine / cider
def sugar(v, a, b, ppg): return (b - a) * 1000 * (v / GAL) / ppg * LB
FACT = {"low": 0.75, "medium": 0.9, "high": 1.25}
SCOTT = {20: (150, 180, 250), 22: (165, 200, 275), 24: (180, 220, 300), 26: (195, 240, 325), 28: (210, 260, 350), 30: (225, 280, 375)}
def kmeta(ppm, v): return ppm * v / 576
def free_so2(ph, m=0.8): return m * (1 + 10**(ph - 1.81))
EQ = {"tartaric": 1.0, "malic": 67.05 / 75.04, "citric": 64.04 / 75.04}
def plan(v, og, fg, need, yan, frac):
    tgt = plato(og) * 10 * FACT[need]; short = max(tgt - yan, 0); g = short * v / (frac * 1000)
    return {"yanTarget": tgt, "shortfall": short, "totalGrams": g,
            "doses": [{"when": "24h-after-pitch", "grams": g / 2}, {"when": "one-third-sugar-break", "grams": g / 2}],
            "oneThirdBreakSg": og - (og - fg) / 3}
yan_cases = []
for brix, (lo, me, hi) in SCOTT.items():
    og = sg_from_plato(brix)
    src = f"Scott Labs Winemaking Handbook table: {brix} °Brix → {lo}/{me}/{hi} ppm (input SG from {brix} °Brix via platoToSg)"
    yan_cases.append(case([og, "low"], lo, 2, src))
    yan_cases.append(case([og, "high"], hi, 3, src))
    # The 2022 table's medium column runs above sugar x 0.90 at 26-30 Brix (240/260/280 vs 234/252/270),
    # so medium is tested against the formula as quoted from the Scott Labs 2016 handbook.
    yan_cases.append(case([og, "medium"], plato(og) * 10 * 0.9, 1e-9,
                          "Scott Labs Winemaking Handbook 2016 formula: sugar (g/L) x 0.90 for medium-need strains"))
mead = {
    "sugarToRaiseGravity": [case([{"volumeL": GAL, "currentSg": 1.0, "targetSg": 1.035, "pointsPerPoundPerGallon": 35}], LB, 1e-9,
                                 "worked example: 1 lb honey at 35 PPG in 1 gal raises gravity 35 points")] +
                           [case([{"volumeL": v, "currentSg": a, "targetSg": b, "pointsPerPoundPerGallon": p}], sugar(v, a, b, p), 1e-9)
                            for v, a, b, p in ((19, 1.0, 1.100, 35), (23, 1.080, 1.090, 46), (20, 0.996, 1.010, 46), (5, 1.0, 1.130, 35), (60, 1.050, 1.060, 46))],
    "yanTarget": yan_cases,
    "nutrientPlan": [case([{"volumeL": v, "og": og, "expectedFg": fg, "need": n, "measuredYan": y, "nitrogenFraction": fr}], plan(v, og, fg, n, y, fr), 1e-9)
                     for v, og, fg, n, y, fr in ((19, 1.100, 1.000, "medium", 0, 0.21), (23, 1.090, 0.996, "high", 50, 0.13),
                                                 (5, 1.120, 1.010, "low", 0, 0.21), (20, 1.095, 0.995, "medium", 400, 0.21), (10, 1.080, 1.000, "high", 20, 0.13))] +
                    [case([{"volumeL": 10, "og": 1.080, "expectedFg": 1.000, "need": "low", "nitrogenFraction": 0.21}], plan(10, 1.080, 1.000, "low", 0, 0.21), 1e-9)],
    "freeSo2Needed": [case([3.4], free_so2(3.4), 1e-9), case([3.2], free_so2(3.2), 1e-9), case([3.6], free_so2(3.6), 1e-9),
                      case([3.5, 0.5], free_so2(3.5, 0.5), 1e-9), case([3.0], free_so2(3.0), 1e-9),
                      case([3.81, 1.0], 101.0, 1e-9, "worked example: pH 3.81 is 2 above pKa 1.81, so free = molecular × 101")],
    "potassiumMetabisulfite": [case([50, 23], 50 * 23 / 576, 1e-12, "57.6% SO2 by weight: 50 mg/L × 23 L / 576"),
                               case([30, 19], kmeta(30, 19), 1e-12), case([25, 100], kmeta(25, 100), 1e-12), case([10, 5], kmeta(10, 5), 1e-12),
                               case([0, 20], 0, 0, "no increase, no metabisulfite")],
    "acidAddition": [case([{"volumeL": v, "currentTa": a, "targetTa": b, "acid": acid}], (b - a) * v * EQ[acid], 1e-9)
                     for v, a, b, acid in ((19, 5.0, 6.5, "tartaric"), (19, 4.0, 6.0, "malic"), (23, 5.5, 7.0, "citric"), (100, 6.0, 6.0, "tartaric"), (10, 3.0, 7.0, "malic"))],
    "blend": [case([[{"volumeL": 10, "abv": 12, "sg": 1.000, "ta": 6}, {"volumeL": 10, "abv": 8, "sg": 1.010, "ta": 8}]],
                   {"volumeL": 20, "abv": 10, "sg": 1.005, "ta": 7}, 1e-9, "worked example: equal volumes average")] +
             [case([[{"volumeL": a, "abv": x}, {"volumeL": b, "abv": y}]], {"volumeL": a + b, "abv": (a * x + b * y) / (a + b)}, 1e-9)
              for a, x, b, y in ((5, 14, 15, 6), (19, 11.5, 4, 13), (100, 12.5, 25, 9))] +
             [case([[{"volumeL": 5, "abv": 10, "ta": 6}, {"volumeL": 5, "abv": 12}, {"volumeL": 10, "abv": 9}]], {"volumeL": 20, "abv": 10.0}, 1e-9,
                   "TA dropped because one lot has none; ABV weighted (50 + 60 + 90) / 20")],
}
SORBIC = 112.13 / 150.22
SORBATE_TABLE = {10: 150, 11: 125, 12: 100, 13: 75, 14: 50}
def sorbate(abv, v):
    mg = 150 - 25 * (abv - 10); return {"sorbicAcidMgL": mg, "grams": mg * v / 1000 / SORBIC}
mead["potassiumSorbate"] = (
    [case([abv, 19], {"sorbicAcidMgL": mg, "grams": mg * 19 / 1000 / SORBIC}, 1e-9,
          f"home-winemaking sorbic acid table: {abv}% ABV needs {mg} mg/L sorbic acid; potassium sorbate is 74.6% sorbic acid")
     for abv, mg in SORBATE_TABLE.items()] +
    [case([abv, v], sorbate(abv, v), 1e-9) for abv, v in ((6.5, 19), (8, 23), (12.5, 100))]
)
write("mead-wine", mead)

# ---------------------------------------------------------------- beer secondary
# Dry-hop standard range 500-800 g/hL (5-8 g/L): Klimczak et al., Molecules 28:6648 (2023), CC BY 4.0.
KLIMCZAK = "Klimczak et al. 2023, Molecules 28:6648 (CC BY 4.0): standard dry-hop dose 500-800 g/hL = 5-8 g/L"
def hop_band(r): return "below-standard" if r < 5 else ("above-standard" if r > 8 else "standard")
# Fruit sugars: USDA FoodData Central SR Legacy, nutrient 269 total sugars, g/100 g (public domain).
USDA = {"raspberry": (167755, 4.42), "cherry-sour": (173954, 8.49), "cherry-sweet": (171719, 12.82),
        "peach": (169928, 8.39), "mango": (169910, 13.66), "blueberry": (171711, 9.96)}
def sg_rise(v, sugar_kg, ppg=46): return (sugar_kg / LB) * ppg / (1000 * v / GAL)
def fruit(v, kg, frac, sg):
    s = kg * frac; r = sg_rise(v, s)
    return {"sugarKg": s, "sgRise": r, "sgAfter": sg + r, "abvIncrease": r * 131.25}
SORBIC_FRAC = 112.13 / 150.22
SWEET = {"sucrose": (46, True), "lactose": (41, False), "maltodextrin": (39, False)}
def sweeten(v, a, b, kind, abv=None, so2=None):
    ppg, ferm = SWEET[kind]
    out = {"kg": (b - a) * 1000 * (v / GAL) / ppg * LB, "fermentable": ferm}
    if ferm and abv is not None: out["sorbateGrams"] = (150 - 25 * (abv - 10)) * v / 1000 / SORBIC_FRAC
    if ferm and so2 is not None: out["metabisulfiteGrams"] = so2 * v / 576
    return out
def after(og, rise, fin, formula="standard"):
    e = og + rise
    return {"effectiveOg": e, "abv": abv_alt(e, fin) if formula == "alternate" else abv_std(e, fin)}
beer = {
    "dryHop": [case([19, 6], {"grams": 114, "band": "standard"}, 1e-9, KLIMCZAK + "; 6 g/L x 19 L = 114 g")] +
              [case([v, r], {"grams": r * v, "band": hop_band(r)}, 1e-9, KLIMCZAK)
               for v, r in ((20, 5), (20, 8), (23, 2.5), (1000, 22), (0.1, 30), (19, 0))],
    "dryHopRate": [case([28.349523125 * 5, 5 * GAL], {"rateGPerL": 28.349523125 / GAL, "band": "standard"}, 1e-9,
                        "1 oz/gal = 28.349523125 g / 3.785411784 L (NIST SP 811)")] +
                  [case([g, v], {"rateGPerL": g / v, "band": hop_band(g / v)}, 1e-9, KLIMCZAK)
                   for g, v in ((100, 20), (160, 20), (200, 20), (0, 10), (2200, 100))],
    "dryHopStandardRange": [case([v], {"minGrams": 5 * v, "maxGrams": 8 * v}, 1e-9, KLIMCZAK) for v in (19, 20, 0.1, 100, 1000)],
    "fruitAddition": [case([{"volumeL": GAL, "fruitKg": LB / 0.1, "sugarFraction": 0.1, "currentSg": 1.010}],
                           {"sugarKg": LB, "sgRise": 0.046, "sgAfter": 1.056, "abvIncrease": 0.046 * 131.25}, 1e-9,
                           "worked example: 1 lb sucrose-equivalent in 1 US gal adds 46 points (SUCROSE_PPG)")] +
                     [case([{"volumeL": v, "fruitKg": kg, "sugarFraction": USDA[f][1] / 100, "currentSg": sg}],
                           fruit(v, kg, USDA[f][1] / 100, sg), 1e-9,
                           f"USDA FoodData Central SR Legacy {USDA[f][0]} ({f}): total sugars {USDA[f][1]} g/100 g")
                      for f, v, kg, sg in (("raspberry", 19, 2, 1.012), ("cherry-sour", 20, 4, 1.010), ("cherry-sweet", 23, 3, 1.008),
                                           ("peach", 19, 2.5, 1.014), ("mango", 10, 1, 0.998), ("blueberry", 0.1, 0.05, 1.000))],
    "backsweeten": [case([{"volumeL": GAL, "currentSg": 1.010, "targetSg": 1.051, "sweetener": "lactose"}],
                         {"kg": LB, "fermentable": False}, 1e-9,
                         "worked example: 1 lb lactose at 41 PPG (Brewer's Friend / Beer Maverick tables) in 1 US gal adds 41 points")] +
                    [case([{"volumeL": v, "currentSg": a, "targetSg": b, "sweetener": k}], sweeten(v, a, b, k), 1e-9)
                     for v, a, b, k in ((19, 1.008, 1.016, "lactose"), (20, 1.010, 1.015, "maltodextrin"), (23, 1.004, 1.012, "sucrose"))] +
                    [case([{"volumeL": 19, "currentSg": 1.008, "targetSg": 1.014, "sweetener": "sucrose", "abvPct": 6, "freeSo2Ppm": 50}],
                          sweeten(19, 1.008, 1.014, "sucrose", 6, 50), 1e-9,
                          "sorbate from the home-winemaking sorbic acid table (as potassiumSorbate); 57.6% SO2 metabisulfite"),
                     case([{"volumeL": 19, "currentSg": 1.008, "targetSg": 1.014, "sweetener": "lactose", "abvPct": 6, "freeSo2Ppm": 50}],
                          sweeten(19, 1.008, 1.014, "lactose", 6, 50), 1e-9, "unfermentable: no stabilizer returned")],
    "abvAfterSecondary": [case([{"og": 1.050, "sgRise": 0.005, "finalSg": 1.010}], {"effectiveOg": 1.055, "abv": 0.045 * 131.25}, 1e-9,
                               "worked example: (1.050 + 0.005 - 1.010) x 131.25")] +
                         [case([{"og": o, "sgRise": r, "finalSg": f, "formula": fm}], after(o, r, f, fm), 1e-9)
                          for o, r, f, fm in ((1.060, 0.010, 1.012, "standard"), (1.090, 0.012, 1.018, "alternate"),
                                              (1.040, 0, 1.008, "standard"), (1.100, 0.020, 1.020, "alternate"), (1.050, 0.003, 0.998, "standard"))],
    "doseForVolume": [case([2, 19], 38, 1e-9, "Machado et al. 2023, Foods 12:1237 (CC BY 4.0): oak chips at 2 g/L; 2 g/L x 19 L")] +
                     [case([r, v], r * v, 1e-9) for r, v in ((0.5, 20), (1, 23), (0, 10), (3, 0.1))],
}
write("beer-secondary", beer)

# ---------------------------------------------------------------- mead / wine / cider secondary
RHO_W = 0.998203  # water at 20 °C, kg/L (CRC Handbook)
AH697 = "USDA ERS Agricultural Handbook 697 (1992, public domain)"
HONEY_SG = 11.84 * LB / GAL / RHO_W  # AH-697 Table 6: honey 11.84 lb/gal
JUICE_BRIX = {"apple-juice": 13, "apple-juice-concentrate": 45, "grape-juice": 16, "grape-juice-concentrate": 50}  # AH-697 Table 40
PEARSON = "Pearson square on gravity points (Menke & Lawlor, 'Blending', Colorado State University enology, 2012)"
def sorb_g(abv, v): return (150 - 25 * (abv - 10)) * v / 1000 / SORBIC_FRAC
def bsweet(v, c, t, s, abv=None, so2=None):
    # Solve (v*(c-1) + x*(s-1)) / (v + x) = t - 1 for x.
    x = v * ((t - 1) - (c - 1)) / ((s - 1) - (t - 1)); fv = v + x
    out = {"sweetenerL": x, "sweetenerKg": x * s * RHO_W, "finalVolumeL": fv}
    if abv is not None: out["abvPct"] = abv * v / fv; out["sorbateGrams"] = sorb_g(out["abvPct"], fv)
    if so2 is not None: out["metabisulfiteGrams"] = so2 * fv / 576
    return out
# Fruit water: USDA FoodData Central SR Legacy nutrient 255 (g/100 g), public domain.
USDA_FRUIT = {"raspberry": (167755, 4.42, 85.75), "cherry-sour": (173954, 8.49, 86.13), "cherry-sweet": (171719, 12.82, 82.25),
              "blackberry": (173946, 4.88, 88.15), "passion-fruit": (169108, 11.2, 72.93), "strawberry": (167762, 4.89, 90.95),
              "mango": (169910, 13.66, 83.46)}
def fruit_mw(v, c, kg, s, w, abv=None):
    jsg = sg_from_plato(100 * s / (s + w)); jl = kg * (s + w) / (jsg * RHO_W); fv = v + jl
    pts = jl * (jsg - 1) / fv
    out = {"sugarKg": kg * s, "juiceL": jl, "finalVolumeL": fv, "sgAfter": (v * c + jl * jsg) / fv, "abvIncrease": pts * 131.25}
    if abv is not None: out["abvPct"] = abv * v / fv
    return out
def og_for(abv, fg, formula):
    # Bisection on the forward formula, independent of the closed-form inverse in TypeScript.
    f = abv_alt if formula == "alternate" else abv_std; lo, hi = fg, 1.2
    for _ in range(200):
        mid = (lo + hi) / 2
        if f(mid, fg) < abv: lo = mid
        else: hi = mid
    return (lo + hi) / 2
def step(v, og, fg, abv, s, n, formula="alternate"):
    req = og_for(abv, fg, formula); o = bsweet(v, og, req, s)
    return {"requiredOg": req, "sweetenerL": o["sweetenerL"], "sweetenerKg": o["sweetenerKg"], "finalVolumeL": o["finalVolumeL"],
            "perFeedL": o["sweetenerL"] / n, "perFeedKg": o["sweetenerKg"] / n}
AWRI = "AWRI, 'Conducting a bentonite fining trial': typical rates trialled 0.1-1.0 g/L"
SCOTT_CHITOSAN = "Scott Laboratories 2024 Winemaking Handbook p.122: Qi'Up XC chitosan 3-10 g/hL"
SCOTT_SILICA = "Scott Laboratories 2024 Winemaking Handbook p.124: Gelocolle silica sol 20-100 mL/hL"
SCOTT_HOT = "Scott Laboratories, Hot Mix Sparkolloid NF TDS: up to 4 lb/1,000 US gal (4 x 453.59237 g / 3785.411784 L)"
SCOTT_COLD = "Scott Laboratories, 'Underripe Fruit: White & Rose' settling table: Cold Mix Sparkolloid 12-24 g/hL (juice)"
FINING = {"bentonite": ("g", 0.1, 1.0, AWRI), "chitosan": ("g", 0.03, 0.1, SCOTT_CHITOSAN), "kieselsol": ("mL", 0.2, 1.0, SCOTT_SILICA),
          "sparkolloid-hot-mix": ("g", 0, 4 * 453.59237 / 3785.411784, SCOTT_HOT), "sparkolloid-cold-mix-juice": ("g", 0.12, 0.24, SCOTT_COLD)}
MONTH = 365.25 / 12
PETRO = "Petrozziello et al. 2021, IntechOpen doi:10.5772/intechopen.93529 (CC BY 3.0)"
OAK_PY = {"powder": (0.5, 2, 15, 4 * MONTH, "powder 0.5-2 g/L, 15 days to 4 months"),
          "chips-white-wine": (0.5, 4, 28, 42, "chips 0.5-4 g/L whites, 4-6 weeks short contact"),
          "chips-red-wine": (1, 6, 28, 42, "chips 1-6 g/L reds, 4-6 weeks short contact"),
          "cubes": (2, 4, MONTH, 6 * MONTH, "cubes 2-4 g/L, 1-6 months"),
          "staves": (1, 5, 6 * MONTH, 12 * MONTH, "small staves 1-5 g/L, 6-12 months")}
mws = {
    "backsweetenToGravity": [case([{"volumeL": 20, "currentSg": 1.000, "targetSg": 1.020, "sweetenerSg": 1.060}],
                                  {"sweetenerL": 10, "sweetenerKg": 10 * 1.060 * RHO_W, "finalVolumeL": 30}, 1e-9,
                                  PEARSON + ": 20 L x 20 points / (60 - 20) points = 10 L")] +
                            [case([{"volumeL": v, "currentSg": c, "targetSg": t, "sweetenerSg": s}], bsweet(v, c, t, s), 1e-9, src)
                             for v, c, t, s, src in ((19, 0.996, 1.012, HONEY_SG, PEARSON + "; honey " + AH697 + " Table 6, 11.84 lb/gal"),
                                                     (23, 1.000, 1.015, sg_from_plato(45), PEARSON + "; apple concentrate 45 °Brix, " + AH697 + " Table 40"),
                                                     (19, 0.998, 1.010, sg_from_plato(13), PEARSON + "; apple juice 13 °Brix, " + AH697 + " Table 40"),
                                                     (0.1, 0.990, 1.005, sg_from_plato(50), PEARSON + "; grape concentrate 50 °Brix, " + AH697 + " Table 40"),
                                                     (1000, 1.002, 1.002, HONEY_SG, PEARSON + ": already at target, nothing to add"))] +
                            [case([{"volumeL": 19, "currentSg": 0.996, "targetSg": 1.010, "sweetenerSg": HONEY_SG, "abvPct": 12, "freeSo2Ppm": 50}],
                                  bsweet(19, 0.996, 1.010, HONEY_SG, 12, 50), 1e-9,
                                  PEARSON + "; sorbate at the diluted ABV from the home-winemaking sorbic acid table; 57.6% SO2 metabisulfite")],
    "fruitAdditionMeadWine": [case([{"volumeL": 9, "currentSg": 1.000, "fruitKg": 1, "sugarFraction": 0.1, "waterFraction": 0.9}],
                                   fruit_mw(9, 1.000, 1, 0.1, 0.9), 1e-9,
                                   "worked example: 1 kg of 10 °Brix juice-equivalent fruit into 9 L of dry mead, blended by gravity points")] +
                             [case([{"volumeL": v, "currentSg": c, "fruitKg": kg, "sugarFraction": USDA_FRUIT[f][1] / 100, "waterFraction": USDA_FRUIT[f][2] / 100}],
                                   fruit_mw(v, c, kg, USDA_FRUIT[f][1] / 100, USDA_FRUIT[f][2] / 100), 1e-9,
                                   f"USDA FoodData Central SR Legacy {USDA_FRUIT[f][0]} ({f}): sugars {USDA_FRUIT[f][1]}, water {USDA_FRUIT[f][2]} g/100 g")
                              for f, v, c, kg in (("raspberry", 19, 1.000, 4), ("cherry-sour", 19, 0.998, 6), ("blackberry", 23, 1.010, 8),
                                                  ("passion-fruit", 0.1, 1.000, 0.02), ("strawberry", 100, 0.996, 30))] +
                             [case([{"volumeL": 19, "currentSg": 1.005, "fruitKg": 5, "sugarFraction": 0.1366, "waterFraction": 0.8346, "abvPct": 13}],
                                   fruit_mw(19, 1.005, 5, 0.1366, 0.8346, 13), 1e-9,
                                   "USDA FoodData Central SR Legacy 169910 (mango); current ABV diluted to the final volume")],
    "stepFeed": [case([{"volumeL": 19, "og": 1.100, "finalSg": 1.000, "targetAbvPct": 15, "sweetenerSg": 1.400, "feeds": 2, "formula": "standard"}],
                      step(19, 1.100, 1.000, 15, 1.400, 2, "standard"), 1e-9,
                      "worked example: required OG = 1.000 + 15 / 131.25 = 1.114286 (abvStandard inverted); " + PEARSON)] +
                 [case([{"volumeL": v, "og": og, "finalSg": fg, "targetAbvPct": a, "sweetenerSg": s, "feeds": n, "formula": fm}],
                       step(v, og, fg, a, s, n, fm), 1e-9, "inverse of abvAlternate/abvStandard by bisection; " + PEARSON)
                  for v, og, fg, a, s, n, fm in ((19, 1.100, 0.996, 16, HONEY_SG, 3, "alternate"), (23, 1.090, 1.010, 14, HONEY_SG, 4, "alternate"),
                                                 (5, 1.080, 1.000, 12.5, sg_from_plato(50), 1, "alternate"), (100, 1.060, 0.995, 9, HONEY_SG, 20, "standard"),
                                                 (0.1, 1.000, 1.000, 18, HONEY_SG, 5, "alternate"))] +
                 [case([{"volumeL": 19, "og": 1.110, "finalSg": 1.000, "targetAbvPct": 17, "sweetenerSg": HONEY_SG, "feeds": 3}],
                       step(19, 1.110, 1.000, 17, HONEY_SG, 3, "alternate"), 1e-9, "formula defaults to alternate; honey " + AH697 + " Table 6")],
    "finingDose": [case([a, v], {"minAmount": lo * v, "maxAmount": hi * v, "unit": u}, 1e-9, src)
                   for a, (u, lo, hi, src) in FINING.items() for v in (19, 0.1, 1000)] +
                  [case(["bentonite", 23], {"minAmount": 2.3, "maxAmount": 23, "unit": "g"}, 1e-9, AWRI + ": 23 L x 0.1-1.0 g/L"),
                   case(["kieselsol", 100], {"minAmount": 20, "maxAmount": 100, "unit": "mL"}, 1e-9, SCOTT_SILICA + ": 1 hL")],
    "oakDose": [case([form, v], {"minGrams": lo * v, "maxGrams": hi * v, "minDays": d0, "maxDays": d1}, 1e-9, f"{PETRO}: {txt}")
                for form, (lo, hi, d0, d1, txt) in OAK_PY.items() for v in (19, 225)] +
               [case(["chips-red-wine", 0.1], {"minGrams": 0.1, "maxGrams": 0.6, "minDays": 28, "maxDays": 42}, 1e-9, f"{PETRO}: chips 1-6 g/L reds")],
    "oakPieces": [case([{"labelPieces": p, "labelVolumeL": lv, "volumeL": v}], p * v / lv, 1e-9, src)
                  for p, lv, v, src in ((1, 5 * 3.785411784, 6 * 3.785411784, "maker's count direction scaled by volume: 1 spiral per 5 US gal, 6 US gal batch = 1.2"),
                                        (2, 23, 11.5, "maker's count direction scaled by volume: 2 sticks per 23 L, half batch = 1"),
                                        (1, 3.785411784, 225, "maker's count direction scaled by volume: 1 piece per US gal into a 225 L barrel"),
                                        (0, 19, 19, "no pieces on the label gives none"))],
}
write("mead-wine-secondary", mws)

# ---------------------------------------------------------------- recipe stats
def og_est(vol, eff, ferms):
    pts = 0.0
    for f in ferms:
        if "liters" in f:
            pts += (f["sg"] - 1) * 1000 * f["liters"] / vol
        else:
            e = eff / 100 if f["mashed"] else 1.0
            pts += (f["potentialSg"] - 1) * 1000 * (f["kg"] / LB) * e / (vol / GAL)
    return 1 + pts / 1000
def fg_est(og, att): return 1 + (og - 1) * (1 - att / 100)
def ebc_to_l(ebc): return (ebc / 1.97 + 0.76) / 1.3546
def stats(vol, eff, ferms, att, hops, boil=None, method="tinseth"):
    og = og_est(vol, eff, ferms); fg = fg_est(og, att)
    abv = abv_alt(og, fg) if og > 1.07 else abv_std(og, fg)
    gb = 1 + (og - 1) * vol / (boil or vol)
    calc = tins if method == "tinseth" else rag
    ibu = sum(calc(h["alphaAcidPct"], h["hopGrams"], h["minutes"], vol, gb) for h in hops)
    grains = [(f["kg"], ebc_to_l(f["colorEbc"])) for f in ferms if "kg" in f and "colorEbc" in f]
    srm = morey(grains, vol) if grains else 0.0
    return {"og": og, "fg": fg, "abvPct": abv, "ibu": ibu, "colorSrm": srm, "colorEbc": srm * 1.97}

pale = {"kg": 4.5, "potentialSg": 1.037, "mashed": True, "colorEbc": 3.9}
crystal = {"kg": 0.35, "potentialSg": 1.034, "mashed": True, "colorEbc": 79}
honey = {"kg": 4.4, "potentialSg": 1.035, "mashed": False, "colorEbc": 4}
apa_hops = [{"alphaAcidPct": 10, "hopGrams": 14, "minutes": 60}, {"alphaAcidPct": 5.5, "hopGrams": 28, "minutes": 10}]
def stats_args(vol, eff, ferms, att, hops, boil=None, method=None):
    a = {"volumeL": vol, "efficiencyPct": eff, "fermentables": ferms, "attenuationPct": att, "hops": hops}
    if boil: a["boilVolumeL"] = boil
    if method: a["ibuMethod"] = method
    return a

def scale(v0, v1, e0, e1): return {"amounts": v1 / v0, "mashed": v1 / v0 * e0 / e1}
def scale_args(v0, v1, e0, e1): return {"fromVolumeL": v0, "toVolumeL": v1, "fromEfficiencyPct": e0, "toEfficiencyPct": e1}
def og_args(vol, eff, ferms): return [{"volumeL": vol, "efficiencyPct": eff, "fermentables": ferms}]
recipe = {
    "estimateOg": [
        case(og_args(5 * GAL, 75, [{"kg": 8 * LB, "potentialSg": 1.037, "mashed": True}]), 1.0444, 1e-9,
             "Palmer, How to Brew, extract efficiency: 8 lb × 37 PPG × 75% / 5 gal = 44.4 points"),
        case(og_args(GAL, 70, [{"kg": LB, "potentialSg": 1.035, "mashed": False}]), 1.035, 1e-9,
             "worked example: 1 lb honey at 35 PPG in 1 gal is 35 points; efficiency doesn't apply"),
        case(og_args(5 * GAL, 75, [{"kg": 6 * LB, "potentialSg": 1.044, "mashed": False}]), 1.0528, 1e-9,
             "worked example: 6 lb dry malt extract at 44 PPG in 5 gal = 52.8 points"),
        case(og_args(19, 72, [{"liters": 19, "sg": 1.05}]), 1.05, 1e-9,
             "definition: undiluted juice keeps its own gravity"),
        case(og_args(20, 72, [{"liters": 10, "sg": 1.06}]), 1.03, 1e-9,
             "dilution by gravity points: 10 L at 1.060 topped up to 20 L = 30 points"),
        case(og_args(20, 72, [pale, crystal]), og_est(20, 72, [pale, crystal]), 1e-12),
        case(og_args(23, 65, [{"liters": 15, "sg": 1.05}, {"kg": 1, "potentialSg": 1.046, "mashed": False}]),
             og_est(23, 65, [{"liters": 15, "sg": 1.05}, {"kg": 1, "potentialSg": 1.046, "mashed": False}]), 1e-12),
        case(og_args(19, 72, [honey]), og_est(19, 72, [honey]), 1e-12),
    ],
    "estimateFg": [
        case([1.05, 75], 1.0125, 1e-12, "worked example: 75% apparent attenuation of 50 points leaves 12.5"),
        case([1.1, 100], 1.0, 1e-12, "definition: 100% apparent attenuation ends at 1.000"),
        case([1.095, 105], fg_est(1.095, 105), 1e-12),
        case([1.065, 80], fg_est(1.065, 80), 1e-12),
        case([1.04, 0], 1.04, 1e-12, "definition: no attenuation, no change"),
    ],
    "recipeStats": [
        case([stats_args(20, 72, [pale, crystal], 78, apa_hops)], stats(20, 72, [pale, crystal], 78, apa_hops), 1e-9),
        case([stats_args(20, 72, [pale, crystal], 78, apa_hops, boil=26)], stats(20, 72, [pale, crystal], 78, apa_hops, boil=26), 1e-9),
        case([stats_args(20, 72, [pale, crystal], 78, apa_hops, method="rager")], stats(20, 72, [pale, crystal], 78, apa_hops, method="rager"), 1e-9),
        case([stats_args(19, 72, [honey], 100, [])], stats(19, 72, [honey], 100, []), 1e-9),
        case([stats_args(23, 72, [{"liters": 23, "sg": 1.095}], 105, [])], stats(23, 72, [{"liters": 23, "sg": 1.095}], 105, []), 1e-9),
        case([stats_args(19, 72, [{"liters": 19, "sg": 1.05}], 100, [])], stats(19, 72, [{"liters": 19, "sg": 1.05}], 100, []), 1e-9),
    ],
    "scaleFactors": [
        case([scale_args(19, 38, 72, 72)], {"amounts": 2, "mashed": 2}, 1e-12,
             "definition: double the volume at the same efficiency doubles everything"),
        case([scale_args(20, 40, 72, 80)], {"amounts": 2, "mashed": 1.8}, 1e-12,
             "Palmer, How to Brew: points = PPG × lb × efficiency / gal, so grain scales by 72/80 when efficiency rises"),
        case([scale_args(23, 10, 65, 75)], scale(23, 10, 65, 75), 1e-12),
    ],
    "styleFit": [
        case([{"og": 1.054, "fg": 1.012, "abvPct": 5.5, "ibu": 38, "colorEbc": 14},
              {"ogMin": 1.045, "ogMax": 1.06, "fgMin": 1.01, "fgMax": 1.015, "abvMinPct": 4.5, "abvMaxPct": 6.2,
               "ibuMin": 30, "ibuMax": 50, "colorEbcMin": 9.85, "colorEbcMax": 19.7}],
             {"og": "inside", "fg": "inside", "abvPct": "inside", "ibu": "inside", "colorEbc": "inside"}, 0,
             "BJCP 2021 18B American Pale Ale ranges (SRM 5–10 as EBC): a typical APA is inside every range"),
        case([{"og": 1.04, "fg": 1.016, "abvPct": 3.2, "ibu": 60, "colorEbc": 30},
              {"ogMin": 1.045, "ogMax": 1.06, "fgMin": 1.01, "fgMax": 1.015, "abvMinPct": 4.5, "abvMaxPct": 6.2,
               "ibuMin": 30, "ibuMax": 50, "colorEbcMin": 9.85, "colorEbcMax": 19.7}],
             {"og": "below", "fg": "above", "abvPct": "below", "ibu": "above", "colorEbc": "above"}, 0, "definition: outside each bound"),
        case([{"og": 1.045, "ibu": 50}, {"ogMin": 1.045, "ogMax": 1.06, "ibuMin": 30, "ibuMax": 50}],
             {"og": "inside", "fg": "unknown", "abvPct": "unknown", "ibu": "inside", "colorEbc": "unknown"}, 0,
             "definition: bounds are inclusive; missing stats are unknown"),
        case([{"og": 1.1, "fg": 0.998, "abvPct": 13.4}, {"ogMin": None, "ogMax": None, "fgMax": 1.01, "abvMinPct": 7.5}],
             {"og": "unknown", "fg": "inside", "abvPct": "inside", "ibu": "unknown", "colorEbc": "unknown"}, 0,
             "definition: a style with no OG bounds (null) is unknown; one bound checks one side (BJCP M1A dry mead has no IBU or colour range)"),
        case([{"fg": 1.02, "abvPct": 6}, {"fgMax": 1.01, "abvMinPct": 7.5}],
             {"og": "unknown", "fg": "above", "abvPct": "below", "ibu": "unknown", "colorEbc": "unknown"}, 0,
             "definition: one bound checks one side"),
    ],
}
write("recipe", recipe)
# ---------------------------------------------------------------- density (weight <-> volume)
# Densities are each source's own ratio, unrounded (docs/research/ingredient-densities.md,
# "brew-math" proposal), so a fixture reproduces the source's measurement exactly.
CUP = GAL / 16; TBSP = GAL / 256; TSP = GAL / 768; FLOZ = GAL / 128; OZ = 0.028349523125
SUGAR = 0.200 / CUP                    # granulated sugar, FDC 169655: 200 g per cup
HONEY = 11.84 * LB / GAL               # honey, USDA ERS AH-697: 11.84 lb per US gallon
AJC = 0.211 / (6 * FLOZ)               # apple juice concentrate, FDC 173934: 211 g per 6 fl oz
TARTAR = 0.003 / TSP                   # cream of tartar, FDC 175041: 3 g per tsp
OATS = 0.081 / CUP                     # flaked oats, lowest usable density: 81 g per cup
CORN_SYRUP = 0.341 / CUP               # light corn syrup, highest usable density: 341 g per cup
FDC = "USDA FoodData Central (CC0)"
density = {
    "volumeToMass": [
        case([CUP, SUGAR], 0.2, 1e-9, f"{FDC} SR Legacy 169655 granulated sugar: 1 cup = 200 g"),
        case([GAL, HONEY], 11.84 * LB, 1e-9, "USDA ERS Agricultural Handbook 697 honey: 11.84 lb per US gallon = 5.370533661 kg"),
        case([6 * FLOZ, AJC], 0.211, 1e-9, f"{FDC} SR Legacy 173934 apple juice concentrate: 6 fl oz = 211 g"),
        case([TSP, TARTAR], 0.003, 1e-9, f"{FDC} SR Legacy 175041 cream of tartar: 1 tsp = 3 g"),
        case([0.001, SUGAR], 0.001 * SUGAR, 1e-9, "edge: 1 mL of granulated sugar, m = rho * V"),
        case([CUP, OATS], 0.081, 1e-9, f"{FDC} flaked oats, lowest usable density: 1 cup = 81 g"),
        case([CUP, CORN_SYRUP], 0.341, 1e-9, f"{FDC} light corn syrup, highest usable density: 1 cup = 341 g"),
        case([0, HONEY], 0, 0, "definition: no volume, no mass"),
    ],
    "massToVolume": [
        case([0.2, SUGAR], CUP, 1e-9, f"{FDC} SR Legacy 169655 granulated sugar: 200 g = 1 cup"),
        case([11.84 * LB, HONEY], GAL, 1e-9, "USDA ERS Agricultural Handbook 697 honey: 11.84 lb = 1 US gallon"),
        case([0.211, AJC], 6 * FLOZ, 1e-9, f"{FDC} SR Legacy 173934 apple juice concentrate: 211 g = 6 fl oz"),
        case([0.003, TARTAR], TSP, 1e-9, f"{FDC} SR Legacy 175041 cream of tartar: 3 g = 1 tsp"),
        case([0.081, OATS], CUP, 1e-9, f"{FDC} flaked oats, lowest usable density: 81 g = 1 cup"),
        case([0.341, CORN_SYRUP], CUP, 1e-9, f"{FDC} light corn syrup, highest usable density: 341 g = 1 cup"),
        case([0.001, HONEY], 0.001 / HONEY, 1e-12, "edge: 1 g of honey, V = m / rho"),
        case([0, SUGAR], 0, 0, "definition: no mass, no volume"),
    ],
    "volumeToWeight": [
        case([1, "cup", "g", SUGAR], 200, 1e-9, f"{FDC} SR Legacy 169655 granulated sugar: 1 cup = 200 g"),
        case([1, "gal", "lb", HONEY], 11.84, 1e-9, "USDA ERS Agricultural Handbook 697 honey: 11.84 lb per US gallon"),
        case([6, "floz", "g", AJC], 211, 1e-9, f"{FDC} SR Legacy 173934 apple juice concentrate: 6 fl oz = 211 g"),
        case([1, "tsp", "g", TARTAR], 3, 1e-9, f"{FDC} SR Legacy 175041 cream of tartar: 1 tsp = 3 g"),
        case([2, "tbsp", "oz", SUGAR], 2 * TBSP * SUGAR / OZ, 1e-9, "unit definitions: 2 tbsp of sugar in avoirdupois oz"),
        case([500, "ml", "kg", HONEY], 0.5 * HONEY, 1e-9, "unit definitions: 500 mL of honey in kg"),
        case([1, "l", "lb", CORN_SYRUP], CORN_SYRUP / LB, 1e-9, "unit definitions: 1 L of light corn syrup in lb"),
    ],
    "weightToVolume": [
        case([200, "g", "cup", SUGAR], 1, 1e-9, f"{FDC} SR Legacy 169655 granulated sugar: 200 g = 1 cup"),
        case([11.84, "lb", "gal", HONEY], 1, 1e-9, "USDA ERS Agricultural Handbook 697 honey: 11.84 lb = 1 US gallon"),
        case([211, "g", "floz", AJC], 6, 1e-9, f"{FDC} SR Legacy 173934 apple juice concentrate: 211 g = 6 fl oz"),
        case([3, "g", "tsp", TARTAR], 1, 1e-9, f"{FDC} SR Legacy 175041 cream of tartar: 3 g = 1 tsp"),
        case([3, "g", "tbsp", TARTAR], 1 / 3, 1e-9, "unit definitions: 1 tsp is 1/3 tbsp"),
        case([12, "oz", "cup", HONEY], 12 * OZ / HONEY / CUP, 1e-9, "unit definitions: 12 oz of honey in US cups"),
        case([1, "kg", "l", OATS], 1 / OATS, 1e-9, "unit definitions: 1 kg of flaked oats in L"),
        case([1, "kg", "ml", HONEY], 1000 / HONEY, 1e-9, "unit definitions: 1 kg of honey in mL"),
    ],
}
write("density", density)
for f in sorted(x for x in os.listdir(OUT) if x.endswith(".json")):
    d = json.load(open(f"{OUT}/{f}"))
    print(f, {k: len(v) for k, v in d.items()})
