import { CLASSES, FARE_DEFAULTS, TICKETING_SYSTEM, DISCOUNT_RATE, APPRAISAL_PERIOD_YEARS } from "./data/config.js";

function annuityFactor(r, n) {
  return r / (1 - Math.pow(1 + r, -n));
}

function fleetSize(distKm, speedKmh, freq, dwellMin, stopCount) {
  const rideHours = (distKm / speedKmh) + (dwellMin * stopCount) / 60;
  const roundTripHours = rideHours * 2 + 0.15; // turnaround buffer
  return Math.ceil(roundTripHours * freq);
}

/**
 * Full national costing model, computed live from the current network build.
 * `options`: { freeBuses, tapTicketing, fareYieldPence, loadFactor }
 */
export function computeCosts(network, options) {
  const fareYield = (options.fareYieldPence ?? FARE_DEFAULTS.fareYieldPencePerKm) / 100 / 1_000_000; // £m per seat-km
  const loadFactor = options.loadFactor ?? FARE_DEFAULTS.loadFactor;
  const hours = FARE_DEFAULTS.operatingHoursPerDay;

  const byClass = {};
  for (const clsKey of Object.keys(CLASSES)) {
    byClass[clsKey] = { distKm: 0, lines: 0, capexM: 0, stockCapexM: 0, opexM: 0, revenueM: 0, annualVehicleKm: 0, fleet: 0 };
  }

  let infraCapexM = 0,
    stockCapexM = 0,
    ferryCapexM = 0,
    opexM = 0,
    revenueM = 0,
    excludedOpexM = 0,
    excludedRevenueM = 0;

  for (const [lineId, info] of network.lineInfo) {
    const cls = CLASSES[info.cls];
    const excluded = !!cls.excludeFromTotals;

    // Ferry frequency is sailings/day (already a daily count, per direction);
    // rail/bus frequency is trains-per-hour and needs scaling by operating hours.
    const dailyVehicleKm =
      cls.mode === "ferry" ? info.distKm * info.freq * 2 : info.distKm * info.freq * hours * 2;
    const annualVehicleKm = dailyVehicleKm * 365;

    const stopCount = info.stops.length;
    const freqPerHour = cls.mode === "ferry" ? info.freq / 24 : info.freq;
    const fleet = fleetSize(info.distKm, cls.speedKmh, freqPerHour, cls.dwellMin, stopCount);

    // Rolling stock is dedicated per service (each branch needs its own
    // trains even where it shares track), so it's still summed per line.
    let lineStockCapex = cls.mode === "ferry" ? fleet * cls.vesselCost : fleet * cls.stockCostPerUnit;

    const isFreeBus = options.freeBuses && cls.mode === "bus";
    const lineOpex = (annualVehicleKm * cls.opexPerKm) / 1_000_000; // £m/yr
    const lineRevenue = isFreeBus ? 0 : (annualVehicleKm * cls.seats * loadFactor) * fareYield; // £m/yr

    const b = byClass[info.cls];
    b.distKm += info.distKm;
    b.lines += 1;
    b.stockCapexM += lineStockCapex;
    b.opexM += lineOpex;
    b.revenueM += lineRevenue;
    b.annualVehicleKm += annualVehicleKm;
    b.fleet += fleet;

    if (excluded) {
      excludedOpexM += lineOpex;
      excludedRevenueM += lineRevenue;
      continue;
    }

    if (cls.mode === "ferry") ferryCapexM += lineStockCapex;
    else stockCapexM += lineStockCapex;
    opexM += lineOpex;
    revenueM += lineRevenue;
  }

  // Infrastructure capex is costed once per physical stretch of track/road,
  // not once per line — a shared trunk segment carrying four branches is one
  // railway built to the busiest spec required, not four parallel railways.
  for (const [, e] of network.edgeAgg) {
    const candidates = e.entries.filter((x) => !CLASSES[x.cls].excludeFromTotals && CLASSES[x.cls].mode !== "ferry");
    if (!candidates.length) continue;
    const primary = candidates.reduce((best, x) => (CLASSES[x.cls].capexPerKm > CLASSES[best.cls].capexPerKm ? x : best));
    const cls = CLASSES[primary.cls];
    const optIndex = Math.max(0, cls.freqOptions.indexOf(primary.freq));
    const freqMultiplier = 1 + 0.25 * optIndex;
    const edgeCapex = e.distKm * cls.capexPerKm * freqMultiplier;
    byClass[primary.cls].capexM += edgeCapex;
    infraCapexM += edgeCapex;
  }

  // Free-bus foregone-revenue figure (what bus revenue would have been if not free)
  let freeBusForegoneM = 0;
  if (options.freeBuses) {
    for (const clsKey of ["bus_trunk", "local_bus"]) {
      const cls = CLASSES[clsKey];
      const b = byClass[clsKey];
      freeBusForegoneM += (b.annualVehicleKm * cls.seats * loadFactor) * fareYield;
    }
  }

  const ticketingCapexM = options.tapTicketing ? TICKETING_SYSTEM.capexM : 0;
  const ticketingOpexM = options.tapTicketing ? TICKETING_SYSTEM.opexPerYearM : 0;

  const totalCapexM = infraCapexM + stockCapexM + ferryCapexM + ticketingCapexM;
  const totalOpexM = opexM + ticketingOpexM;
  const totalRevenueM = revenueM;

  const annuity = annuityFactor(DISCOUNT_RATE, APPRAISAL_PERIOD_YEARS);
  const annualisedCapexM = totalCapexM * annuity;
  const netAnnualPublicCostM = annualisedCapexM + totalOpexM - totalRevenueM;

  return {
    byClass,
    infraCapexM,
    stockCapexM,
    ferryCapexM,
    ticketingCapexM,
    ticketingOpexM,
    opexM,
    revenueM,
    totalCapexM,
    totalOpexM,
    totalRevenueM,
    annualisedCapexM,
    netAnnualPublicCostM,
    freeBusForegoneM,
    excludedOpexM,
    excludedRevenueM,
    farebox: totalOpexM > 0 ? totalRevenueM / totalOpexM : 0,
  };
}
