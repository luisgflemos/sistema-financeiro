import assert from "node:assert/strict";
import {
  planningPreset,
  shiftPlanningPeriod,
} from "../src/planning-period-model.ts";
assert.deepEqual(planningPreset("month", "2024-02-15"), {
  mode: "month",
  start: "2024-02-01",
  end: "2024-02-29",
});
assert.deepEqual(
  shiftPlanningPeriod(planningPreset("month", "2026-12-31"), 1),
  { mode: "month", start: "2027-01-01", end: "2027-01-31" },
);
assert.deepEqual(planningPreset("week", "2026-12-01"), {
  mode: "week",
  start: "2026-11-30",
  end: "2026-12-06",
});
assert.deepEqual(planningPreset("last30", "2026-12-01"), {
  mode: "last30",
  start: "2026-11-02",
  end: "2026-12-01",
});
assert.deepEqual(
  shiftPlanningPeriod(
    { mode: "custom", start: "2026-11-01", end: "2026-11-10" },
    -1,
  ),
  { mode: "custom", start: "2026-10-22", end: "2026-10-31" },
);
assert.deepEqual(planningPreset("all", "2026-12-01"), {
  mode: "all",
  start: "",
  end: "",
});
console.log(
  "Períodos de Lançamentos: meses fechados, virada de ano, semana e intervalos inclusivos OK",
);
