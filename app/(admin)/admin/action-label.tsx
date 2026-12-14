// Intrinsic label reservation for native controls whose persistent icon,
// filename-specific accessible name or multi-stage recovery copy must survive.
export function ActionLabel({ labels, active }: { labels: readonly string[]; active: number }) {
  return <span className="grid min-w-0">{labels.map((label, index) =>
    <span key={label} className={`col-start-1 row-start-1 ${index === active ? "" : "invisible"}`} aria-hidden={index !== active}>{label}</span>
  )}</span>;
}
