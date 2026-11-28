import assert from "node:assert/strict";
import {
  comparisonPreset,
  comparisonError,
  percentageChange,
  alignComparisonEnd,
} from "../src/monitor-comparison.ts";
const month = comparisonPreset("month", "2026-06-15", "2026-01-15");
assert.deepEqual(month, {
  start: "2026-06-01",
  end: "2026-06-30",
  previous_start: "2026-05-01",
  previous_end: "2026-05-31",
});
for (const preset of ["month", "quarter", "semester", "year"])
  for (const end of [
    "2026-01-31",
    "2026-02-28",
    "2026-03-30",
    "2026-06-15",
    "2024-02-29",
    "2024-03-15",
  ])
    assert.equal(
      comparisonError(
        comparisonPreset(preset, end, end.slice(0, 7) + "-01"),
        "2026-11-28",
      ),
      "",
      preset + " " + end,
    );
assert.equal(
  comparisonError(
    { ...month, previous_end: "2026-05-15" },
    "2026-11-28",
  ).includes("quantidade"),
  true,
);
assert.equal(
  comparisonError(
    { ...month, previous_start: month.start, previous_end: month.end },
    "2026-11-28",
  ).includes("terminar antes"),
  true,
);
assert.equal(
  comparisonError({ ...month, start: "", end: "" }, "2026-11-28"),
  "Preencha as quatro datas.",
);
const adjusted = alignComparisonEnd(
  {
    start: "2026-06-01",
    end: "2026-06-30",
    previous_start: "2026-05-01",
    previous_end: "2026-05-31",
  },
  "2026-06-15",
);
assert.equal(adjusted.previous_end, "2026-05-15");
assert.equal(comparisonError(adjusted, "2026-11-28"), "");
assert.equal(percentageChange(-50000n, -55000n, true), "+10,0%");
assert.equal(percentageChange(-50000n, -45000n, true), "−10,0%");
assert.equal(percentageChange(50000n, 55000n, false), "+10,0%");
assert.equal(percentageChange(0n, 55000n, false), "Sem base");
assert.equal(percentageChange(0n, 0n, false), "—");
assert.equal(percentageChange(300n, 301n, false), "+0,3%");
assert.equal(
  percentageChange(99999999999999999900n, 109999999999999999890n, false),
  "+10,0%",
);
console.log(
  "Comparação: calendários, intervalos equivalentes, cobertura e variações exatas aprovados.",
);

assert.deepEqual(comparisonPreset("quarter", "2026-02-15", "2026-01-01"), {
  start: "2026-01-01",
  end: "2026-03-31",
  previous_start: "2025-10-01",
  previous_end: "2025-12-31",
});
assert.deepEqual(comparisonPreset("semester", "2026-10-15", "2026-01-01"), {
  start: "2026-07-01",
  end: "2026-12-31",
  previous_start: "2026-01-01",
  previous_end: "2026-06-30",
});
const february = alignComparisonEnd(
  comparisonPreset("month", "2026-03-01", "2026-03-01"),
  "2026-03-30",
);
assert.equal(february.end, "2026-03-28");
assert.equal(february.previous_end, "2026-02-28");
assert.equal(comparisonError(february, "2026-11-28"), "");
