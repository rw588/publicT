// Network configuration: per-class operating, capacity and cost assumptions.
// All figures are illustrative planning assumptions for a campaign demonstrator,
// broadly anchored to published UK/European rail, bus and ferry cost benchmarks
// (Network Rail enhancement costs, DfT bus statistics, HMT Green Book discounting,
// TfL Oyster/contactless programme costs). They are NOT a costed business case.
// Edit the numbers below to test different assumptions — everything downstream
// recalculates live.

export const HUBS = ["london", "edinburgh", "cardiff"];

// Frequency options are trains/buses per hour, except ferry classes which are
// sailings per day (converted to an effective headway internally).
export const CLASSES = {
  trunk: {
    label: "Trunk InterCity",
    tierHint: "Capital ↔ Capital / Major City",
    mode: "rail",
    color: "#2a78d6",
    colorDark: "#3987e5",
    speedKmh: 175,
    dwellMin: 1.5,
    freqOptions: [2, 3, 4, 6],
    defaultFreq: 4,
    capacityCeiling: 14,
    seats: 500,
    capexPerKm: 8.0, // £m per km at baseline frequency
    stockCostPerUnit: 15, // £m per trainset
    opexPerKm: 12, // £ per vehicle-km
  },
  intercity: {
    label: "InterCity / Regional Express",
    tierHint: "Major City ↔ Major City",
    mode: "rail",
    color: "#008300",
    colorDark: "#008300",
    speedKmh: 130,
    dwellMin: 1.5,
    freqOptions: [1, 2, 3, 4],
    defaultFreq: 2,
    capacityCeiling: 10,
    seats: 350,
    capexPerKm: 5.0,
    stockCostPerUnit: 10,
    opexPerKm: 10,
  },
  regional: {
    label: "Regional Rail",
    tierHint: "City ↔ Town",
    mode: "rail",
    color: "#e87ba4",
    colorDark: "#d55181",
    speedKmh: 90,
    dwellMin: 1.2,
    freqOptions: [1, 2, 3],
    defaultFreq: 1,
    capacityCeiling: 8,
    seats: 200,
    capexPerKm: 3.0,
    stockCostPerUnit: 7,
    opexPerKm: 8,
  },
  local_rail: {
    label: "Local / Branch Rail",
    tierHint: "Town ↔ Small Town",
    mode: "rail",
    color: "#eda100",
    colorDark: "#c98500",
    speedKmh: 70,
    dwellMin: 1.0,
    freqOptions: [1, 2],
    defaultFreq: 1,
    capacityCeiling: 5,
    seats: 120,
    capexPerKm: 2.0,
    stockCostPerUnit: 5,
    opexPerKm: 7,
  },
  bus_trunk: {
    label: "Express Coach",
    tierHint: "Where rail is thin or absent",
    mode: "bus",
    color: "#1baf7a",
    colorDark: "#199e70",
    speedKmh: 70,
    dwellMin: 0.5,
    freqOptions: [1, 2, 4, 6],
    defaultFreq: 2,
    capacityCeiling: 30,
    seats: 55,
    capexPerKm: 0.35,
    stockCostPerUnit: 0.38,
    opexPerKm: 2.3,
  },
  local_bus: {
    label: "Local Bus (free-at-point-of-use candidate)",
    tierHint: "Town ↔ Village",
    mode: "bus",
    color: "#eb6834",
    colorDark: "#d95926",
    speedKmh: 35,
    dwellMin: 0.4,
    freqOptions: [1, 2, 4],
    defaultFreq: 2,
    capacityCeiling: 40,
    seats: 70,
    capexPerKm: 0.15,
    stockCostPerUnit: 0.32,
    opexPerKm: 1.9,
  },
  ferry: {
    label: "Domestic Ferry",
    tierHint: "Islands & GB↔NI lifeline routes",
    mode: "ferry",
    color: "#4a3aa7",
    colorDark: "#9085e9",
    speedKmh: 32,
    dwellMin: 20,
    freqOptions: [4, 8, 12, 24], // sailings/day
    defaultFreq: 8,
    capacityCeiling: null,
    seats: 250,
    capexPerKm: 0, // ferries cost per-vessel, not per-km — see vesselCost
    vesselCost: 85, // £m per additional vessel
    stockCostPerUnit: 85,
    opexPerKm: 26,
  },
  intl_ferry: {
    label: "International Ferry (context only)",
    tierHint: "Excluded from UK cost totals",
    mode: "ferry",
    color: "#8b8f9a",
    colorDark: "#9a9ea8",
    speedKmh: 32,
    dwellMin: 25,
    freqOptions: [2, 4, 8],
    defaultFreq: 4,
    capacityCeiling: null,
    seats: 250,
    capexPerKm: 0,
    vesselCost: 85,
    stockCostPerUnit: 85,
    opexPerKm: 26,
    excludeFromTotals: true,
  },
  intl_land: {
    label: "Cross-border Rail/Coach (context only)",
    tierHint: "Excluded from UK cost totals",
    mode: "rail",
    color: "#8b8f9a",
    colorDark: "#9a9ea8",
    speedKmh: 110,
    dwellMin: 2,
    freqOptions: [1, 2, 4],
    defaultFreq: 2,
    capacityCeiling: null,
    seats: 300,
    capexPerKm: 4,
    stockCostPerUnit: 9,
    opexPerKm: 9,
    excludeFromTotals: true,
  },
};

export const INTERCHANGE_PENALTY_MIN = {
  rail_rail: 8,
  rail_bus: 10,
  bus_bus: 6,
  rail_ferry: 30,
  bus_ferry: 30,
  ferry_ferry: 20,
};

// Fare & revenue assumptions (adjustable in the Costing panel)
export const FARE_DEFAULTS = {
  fareYieldPencePerKm: 12, // average fare yield, pence per passenger-km
  loadFactor: 0.42, // average proportion of seats occupied across the day
  operatingHoursPerDay: 18,
  busFarebox: 0.4, // current UK bus farebox recovery ratio (outside London), pre-reform
  ticketingUpliftPct: 8, // assumed patronage uplift from simplified tap ticketing
};

// National contactless tap-in/tap-out ticketing system (illustrative, scaled
// from TfL's Oyster + contactless EMV programme costs to a GB-wide rollout).
export const TICKETING_SYSTEM = {
  capexM: 350, // £m one-off: validators at every stop/station + central platform
  opexPerYearM: 55, // £m/yr: transaction processing, maintenance, support
};

// HMT Green Book style social discount rate, used only to show an
// annualised-equivalent of capex alongside annual opex.
export const DISCOUNT_RATE = 0.035;
export const APPRAISAL_PERIOD_YEARS = 30;

export const TIER_LABELS = {
  0: "Capital (synced hub)",
  1: "Major city",
  2: "City / large town",
  3: "Town",
  4: "International gateway",
};

export const NATION_LABELS = {
  E: "England",
  S: "Scotland",
  W: "Wales",
  N: "Northern Ireland",
  IE: "Ireland",
  FR: "France",
  ES: "Spain",
  NL: "Netherlands",
};
