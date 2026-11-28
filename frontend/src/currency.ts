/** Presentation only: stored amounts remain magnitudes plus CREDIT/DEBIT. */
export function brl(value: string, direction?: string) {
  const parsed = /^([+−-]?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!parsed) return "—";
  const fraction = (parsed[3] ?? "").padEnd(3, "0");
  let units = BigInt(parsed[2]) * 100n + BigInt(fraction.slice(0, 2));
  if (fraction[2] >= "5") units += 1n;
  const negative =
    units !== 0n &&
    (direction === "DEBIT" ||
      (!direction && (parsed[1] === "-" || parsed[1] === "−")));
  const whole = (units / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}R$\u00a0${whole},${(units % 100n).toString().padStart(2, "0")}`;
}
